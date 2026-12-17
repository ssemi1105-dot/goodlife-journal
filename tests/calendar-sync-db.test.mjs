import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { PGlite } = require(process.env.PGLITE_PACKAGE || '@electric-sql/pglite');
const readMigration = name => readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
const connections = 'public.google_calendar_connections';
const targets = 'public.google_calendar_targets';
const links = 'public.google_calendar_links';
const alice = crypto.randomUUID(), bob = crypto.randomUUID(), record = crypto.randomUUID();
const hash = 'a'.repeat(64);
const denied = { code: '42501' };
const invalid = { code: '23514' };
const duplicate = { code: '23505' };
const missingOwner = { code: '23503' };
const applyEventFn = 'public.apply_google_calendar_event(uuid,uuid,uuid,text,text,text,timestamptz,jsonb,text)';

test('Google Calendar sync upgrades existing connections and isolates per-owner state', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const initial = await readMigration('202612170001_google_calendar_connections.sql');
  const sync = await readMigration('202612170002_google_calendar_sync.sql');
  const query = (sql, ...args) => pg.query(sql, args);
  const rows = async (sql, ...args) => (await query(sql, ...args)).rows;
  const owned = (table, owner) => rows(`select * from ${table} where user_id=$1`, owner);
  const addTarget = (owner, calendarId, digest = hash) => query(
    `insert into ${targets} (user_id, account_hash, calendar_id) values ($1,$2,$3) returning id`,
    owner, digest, calendarId);
  const addLink = (owner, target, key = record, google = 'event-a') => query(
    `insert into ${links} (user_id,target_id,record_id,google_id,kind,source,state,base_hash)
      values ($1,$2,$3,$4,'event','goodlife','sending',$5)`, owner, target, key, google, hash);

  // Simulate a project whose default grants would otherwise expose all new tables.
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role without_grants;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${alice}'), ('${bob}');
    create table public.records (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      category_id text not null, occurred_on date not null default current_date,
      title text not null default '', amount numeric not null default 0, income_amount numeric not null default 0,
      rating numeric, visibility text not null default 'private', data jsonb not null default '{}',
      created_at timestamptz not null default now(), updated_at timestamptz not null default now()
    );
    alter table public.records enable row level security;
    grant select, insert, update, delete on public.records to service_role;
    alter default privileges in schema public grant all on tables to public, anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to public, anon, authenticated;
  `);
  await pg.exec(initial);
  await pg.exec(`
    insert into ${connections} (user_id, google_subject, email, refresh_ciphertext, scopes, connected_at)
      values ('${alice}', 'google-a', 'a@example.invalid', 'sealed', array['openid'], now());
    insert into ${connections} (user_id, pending_phase, pending_challenge, pending_state_hash, pending_expires_at)
      values ('${bob}', 'pending', repeat('x',43), repeat('b',64), now() + interval '10 minutes');
  `);
  const originals = await rows(`select * from ${connections} order by user_id`);
  await pg.exec(sync);
  await t.test('connected and pending OAuth flows survive upgrade with sync disabled', async () => {
    assert.deepEqual(await rows(`select * from ${connections} order by user_id`),
      originals.map(row => ({ ...row, sync_enabled: false, sync_until: null, sync_last_at: null })));
    const oldRevision = (await owned(connections, alice))[0].revision;
    await pg.exec('set role service_role');
    const lease = `update ${connections} set sync_enabled=true, sync_until=now()+interval '60 seconds',
      revision=gen_random_uuid() where user_id=$1 and revision=$2 returning revision`;
    assert.equal((await query(lease, bob, oldRevision)).affectedRows, 0);
    assert.equal((await query(lease, alice, oldRevision)).affectedRows, 1);
    assert.equal((await query(lease, alice, oldRevision)).affectedRows, 0);
    assert.equal((await owned(connections, bob))[0].sync_enabled, false);
    await query(`update ${connections} set sync_until=null, sync_last_at=now() where user_id=$1`, alice);
    await pg.exec('reset role');
  });

  await pg.exec('set role service_role');
  const a = (await addTarget(alice, 'a@group.calendar.google.com')).rows[0].id;
  const b = (await addTarget(bob, 'b@group.calendar.google.com')).rows[0].id;
  await addLink(alice, a);
  await addLink(bob, b);
  await t.test('service can only pair links with their own target and cannot reuse identities', async () => {
    await assert.rejects(addTarget(crypto.randomUUID(), 'missing'), missingOwner);
    await assert.rejects(addTarget(alice, 'another'), duplicate);
    await assert.rejects(addTarget(bob, 'a@group.calendar.google.com', 'b'.repeat(64)), duplicate);
    await assert.rejects(addTarget(alice, 'new', 'malformed'), invalid);
    for (const id of ['primary', 'Primary', ' ']) {
      await assert.rejects(addTarget(alice, id, 'b'.repeat(64)), invalid);
    }
    await assert.rejects(addLink(alice, b), missingOwner);
    await assert.rejects(addLink(bob, a), missingOwner);
    await assert.rejects(query(`update ${links} set target_id=$1 where user_id=$2`, b, alice), missingOwner);
    await assert.rejects(addLink(alice, a, record, 'new'), duplicate);
    await assert.rejects(addLink(alice, a, crypto.randomUUID()), duplicate);
    await assert.rejects(query(`update ${targets} set calendar_id='other'`), denied);
    await assert.rejects(query(`delete from ${links}`), denied);
    for (const table of [targets, links]) await assert.rejects(query('truncate ' + table + ' cascade'), denied);
  });

  await t.test('service can advance sync checkpoints but malformed states and invalid hashes fail', async () => {
    const update = patch => query(`update ${links} set ${patch} where user_id=$1 and target_id=$2 and record_id=$3`, alice, a, record);
    for (const patch of [
      "kind='other'", "source='other'", "state='other'", "google_id=''", "google_id=repeat('a',1025)",
      "state='deleted'", "state='live',base_hash=null", "base_hash=repeat('g',64)", "base_hash='bad'",
      "kind='event',state='hidden'", "kind='journal',state='receiving'",
    ]) await assert.rejects(update(patch), invalid);
    for (const patch of [
      "state='live'", "state='deleting'", "state='deleted',base_hash=null",
      "state='receiving',base_hash=repeat('b',64),source='google'",
      "state='live'", "kind='journal',state='hidden',source='goodlife'",
    ]) assert.equal((await update(patch)).affectedRows, 1);
    assert.equal((await owned(links, alice))[0].state, 'hidden');
    assert.equal((await owned(links, bob))[0].state, 'sending');
  });
  await pg.exec('reset role');

  await t.test('reapplying removes table and column grants while preserving leases, mappings and checkpoints', async () => {
    const snapshot = async () => Promise.all([connections, targets, links].map(table => rows(`select * from ${table} order by user_id`)));
    const before = await snapshot();
    await pg.exec(`
      grant select (sync_until), update (sync_enabled) on ${connections} to public, anon, authenticated;
      grant select, insert, update, delete on ${targets}, ${links} to public, anon, authenticated;
      grant select (calendar_id), update (account_hash) on ${targets} to public, anon, authenticated;
      grant select (google_id), update (state) on ${links} to public, anon, authenticated;
      grant execute on function ${applyEventFn} to public, anon, authenticated;
    `);
    await pg.exec(sync);
    assert.deepEqual(await snapshot(), before);
    for (const table of [targets, links]) {
      assert.equal((await rows('select relrowsecurity from pg_class where oid = $1::regclass', table))[0].relrowsecurity, true);
    }
    for (const role of ['anon', 'authenticated', 'without_grants']) {
      await pg.exec(`set role ${role}; set request.jwt.claim.sub = '${alice}'`);
      await assert.rejects(rows(`select sync_until from ${connections}`), denied);
      await assert.rejects(query(`update ${connections} set sync_enabled=true`), denied);
      await assert.rejects(rows(`select calendar_id from ${targets}`), denied);
      await assert.rejects(query(`update ${targets} set account_hash=repeat('b',64)`), denied);
      await assert.rejects(rows(`select google_id from ${links}`), denied);
      await assert.rejects(query(`update ${links} set state='live'`), denied);
      await assert.rejects(addTarget(alice, 'new', 'c'.repeat(64)), denied);
      await assert.rejects(addLink(alice, a, crypto.randomUUID(), 'new'), denied);
      for (const table of [targets, links]) await assert.rejects(query(`delete from ${table}`), denied);
      await pg.exec('reset role');
    }
  });

  await t.test('restrictive RLS survives accidental future grants and permissive policies', async () => {
    for (const table of [targets, links]) await pg.exec(`
      grant select, insert, update, delete on ${table} to anon, authenticated;
      create policy unrelated_access on ${table} for all using (true) with check (true);
    `);
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`set role ${role}; set request.jwt.claim.sub = '${alice}'`);
      await assert.rejects(addTarget(alice, 'extra', 'd'.repeat(64)), denied);
      await assert.rejects(addLink(alice, a, crypto.randomUUID(), 'other'), denied);
      for (const table of [targets, links]) {
        assert.deepEqual(await rows(`select * from ${table}`), []);
        assert.equal((await query(`update ${table} set user_id=$1`, bob)).affectedRows, 0);
        assert.equal((await query(`delete from ${table}`)).affectedRows, 0);
      }
      await pg.exec('reset role');
    }
  });

  // Named arguments mirror the server's PostgREST call. No client should
  // receive EXECUTE even when project defaults grant it to PUBLIC.
  const day = '2026-12-17';
  const revision = n => '2026-12-17T10:00:0' + n + '.000Z';
  const patch = (title, n) => ({
    category_id: '__calendar_event', visibility: 'private', title, occurred_on: day, updated_at: revision(n),
    data: { title, date: day, endDate: day, startTime: '', endTime: '', memo: '' },
    amount: 0, income_amount: 0, rating: null,
  });
  const key = crypto.randomUUID(), google = 'inbound', newer = 'c'.repeat(64);
  const apply = async (changes = {}) => {
    const args = {
      p_user_id: alice, p_target_id: a, p_record_id: key, p_google_id: google, p_state: 'receiving',
      p_base_hash: hash, p_expected_updated_at: null, p_patch: patch('개인 일정', 1), p_next_hash: hash, ...changes,
    };
    const names = Object.keys(args).map((name, i) => name + ' => $' + (i + 1)).join(',');
    const result = await rows('select public.apply_google_calendar_event(' + names + ') as ok', ...Object.values(args));
    return result[0].ok;
  };
  const readRecord = async () => (await rows('select * from public.records where id=$1', key))[0];
  const readLink = async () => (await rows(
    `select state, base_hash from ${links} where user_id=$1 and target_id=$2 and record_id=$3`, alice, a, key))[0];
  const edit = { p_state: 'live', p_expected_updated_at: revision(1), p_patch: patch('변경된 일정', 2), p_next_hash: newer };

  await t.test('only the service role can commit an imported event and its checkpoint', async () => {
    const canApply = async role => (await rows("select has_function_privilege($1,$2,'EXECUTE') as allowed",
      role, applyEventFn))[0].allowed;
    assert.equal(await canApply('service_role'), true);
    for (const role of ['anon', 'authenticated', 'without_grants']) {
      assert.equal(await canApply(role), false);
      await pg.exec(`set role ${role}; set request.jwt.claim.sub = '${alice}'`);
      await assert.rejects(apply(), denied);
      await pg.exec('reset role');
    }
    await pg.exec('set role service_role');
    assert.equal(await apply(), false, 'an import requires a reserved link');
    await query(`insert into ${links} (user_id,target_id,record_id,google_id,kind,source,state,base_hash)
      values ($1,$2,$3,$4,'event','google','receiving',$5)`, alice, a, key, google, hash);
    assert.equal(await apply(), true);
    assert.equal(await apply(), false, 'replaying the insert is a no-op');
    const row = await readRecord();
    assert.equal(row.user_id, alice);
    assert.equal(row.visibility, 'private');
    assert.equal(row.category_id, '__calendar_event');
    assert.equal(row.title, '개인 일정');
    assert.equal(row.updated_at.toISOString(), revision(1));
    assert.deepEqual(row.data, patch(row.title, 1).data);
    assert.deepEqual(await readLink(), { state:'live', base_hash:hash });
    await pg.exec('reset role');
  });

  await t.test('a stale or foreign event cannot advance the link or modify an existing record', async () => {
    await pg.exec('set role service_role');
    const before = await readRecord();
    for (const mismatch of [
      { p_user_id: bob }, { p_target_id: b }, { p_record_id: crypto.randomUUID() }, { p_google_id: 'different' },
      { p_state: 'receiving' }, { p_base_hash: newer }, { p_expected_updated_at: revision(0) }, { p_expected_updated_at: null },
    ]) assert.equal(await apply({ ...edit, ...mismatch }), false, JSON.stringify(mismatch));
    assert.deepEqual(await readRecord(), before);
    assert.deepEqual(await readLink(), { state:'live', base_hash:hash });
    // A malformed binding must still respect the row's actual owner, category and kind.
    await query('update public.records set user_id=$1 where id=$2', bob, key);
    assert.equal(await apply(edit), false);
    await query("update public.records set user_id=$1, category_id='workMeal' where id=$2", alice, key);
    assert.equal(await apply(edit), false);
    await query("update public.records set category_id='__trash', data=$2 where id=$1",
      key, { record: { id:key, category_id:'workMeal', data:before.data } });
    assert.equal(await apply(edit), false, 'never convert a trashed journal row to a schedule');
    await query("update public.records set category_id='__calendar_event', data=$2 where id=$1", key, before.data);
    await query(`update ${links} set kind='journal' where record_id=$1`, key);
    assert.equal(await apply(edit), false);
    await query(`update ${links} set kind='event' where record_id=$1`, key);
    assert.deepEqual(await readRecord(), before);
    assert.deepEqual(await readLink(), { state:'live', base_hash:hash });
    await pg.exec('reset role');
  });

  await t.test('failure to write a checkpoint rolls back the event change', async () => {
    const before = await readRecord();
    await pg.exec(`alter table ${links} add constraint simulate_failure check (base_hash <> '${newer}'); set role service_role`);
    await assert.rejects(apply(edit), invalid);
    assert.deepEqual(await readRecord(), before);
    assert.deepEqual(await readLink(), { state:'live', base_hash:hash });
    await pg.exec(`reset role; alter table ${links} drop constraint simulate_failure`);
  });

  await t.test('update, soft delete, restore and explicit recovery after purge keep the same private event id', async () => {
    await pg.exec('set role service_role');
    assert.equal(await apply(edit), true);
    const saved = await readRecord();
    assert.equal(saved.title, edit.p_patch.title);
    assert.deepEqual(await readLink(), { state:'live', base_hash:newer });
    const trash = {
      category_id: '__trash', title: '', visibility: 'private', amount: 0, income_amount: 0, rating: null,
      updated_at: revision(3), data: { record: { id:key, category_id:saved.category_id, title:saved.title,
        data:saved.data, created_at:saved.created_at.toISOString(), occurred_on:day, amount:0, income_amount:0, rating:null } },
    };
    const invalidTrash = structuredClone(trash);
    invalidTrash.data.record.category_id = 'workMeal';
    assert.equal(await apply({ p_state:'live', p_base_hash:newer, p_expected_updated_at:revision(2),
      p_patch:invalidTrash, p_next_hash:null }), false);
    assert.deepEqual(await readRecord(), saved);
    assert.equal(await apply({ p_state:'live', p_base_hash:newer, p_expected_updated_at:revision(2),
      p_patch:trash, p_next_hash:null }), true);
    assert.deepEqual((await readRecord()).data, trash.data);
    assert.deepEqual(await readLink(), { state:'deleted', base_hash:null });
    assert.equal(await apply({ p_state:'deleted', p_base_hash:null, p_expected_updated_at:revision(3),
      p_patch:patch('복구', 4) }), true);
    assert.equal((await readRecord()).title, '복구');
    assert.deepEqual(await readLink(), { state:'live', base_hash:hash });
    await query('delete from public.records where id=$1', key);
    assert.equal(await apply({ ...edit, p_expected_updated_at:revision(4) }), false);
    assert.equal(await readRecord(), undefined);
    assert.equal(await apply({ ...edit, p_expected_updated_at:null }), true);
    assert.equal((await readRecord()).user_id, alice);
    assert.deepEqual(await readLink(), { state:'live', base_hash:newer });
    await pg.exec('reset role');
  });

  await t.test('an old remote copy cannot resurrect a permanently purged deleted event', async () => {
    await pg.exec('set role service_role');
    await query(`update ${links} set state='deleted', base_hash=null where record_id=$1`, key);
    await query('delete from public.records where id=$1', key);
    assert.equal(await apply({ p_state:'deleted', p_base_hash:null, p_expected_updated_at:null }), false);
    assert.equal(await readRecord(), undefined);
    assert.deepEqual(await readLink(), { state:'deleted', base_hash:null });
    await pg.exec('reset role');
  });

  await t.test('disconnect preserves the mapping, deleting a target or owner clears only that scope', async () => {
    await pg.exec('set role service_role');
    await query(`delete from ${connections} where user_id=$1`, alice);
    assert.equal((await owned(targets, alice))[0].id, a);
    assert.deepEqual((await owned(links, alice)).map(link => link.google_id).sort(), ['event-a', google]);
    await query(`delete from ${targets} where user_id=$1 and id=$2`, alice, a);
    assert.deepEqual(await owned(links, alice), []);
    for (const table of [connections, targets, links]) assert.equal((await owned(table, bob)).length, 1);
    await pg.exec('reset role');
    await query('delete from auth.users where id=$1', bob);
    for (const table of [connections, targets, links]) assert.deepEqual(await owned(table, bob), []);
  });
});
