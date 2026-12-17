import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { PGlite } = require(process.env.PGLITE_PACKAGE || '@electric-sql/pglite');
const migration = new URL('../supabase/migrations/202612170001_google_calendar_connections.sql', import.meta.url);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const table = 'public.google_calendar_connections';

test('Google Calendar connections use isolated, service-only storage', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const sql = await readFile(migration, 'utf8');
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role without_grants;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${A}'), ('${B}');
    alter default privileges in schema public grant all on tables to public, anon, authenticated, service_role;
  `);
  await pg.exec(sql);

  const start = `insert into ${table}
    (user_id, pending_state_hash, pending_challenge, pending_expires_at, pending_phase)
    values ($1, repeat('a',64), repeat('A',41) || '_-', now()+interval '10 minutes', 'pending')
    returning revision`;
  const revision = async id => (await pg.query(`select revision from ${table} where user_id=$1`, [id])).rows[0]?.revision;
  await pg.exec('set role service_role');
  const initial = (await pg.query(start, [A])).rows[0].revision;
  await pg.exec('reset role');

  await t.test('reapplying the migration preserves rows and removes client and column grants', async () => {
    await pg.exec(`grant select (email), update (refresh_ciphertext) on ${table} to public, anon, authenticated;`);
    await pg.exec(sql);
    assert.equal(await revision(A), initial);
    assert.equal((await pg.query(`select relrowsecurity from pg_class where oid='${table}'::regclass`)).rows[0].relrowsecurity, true);
    for (const role of ['anon', 'authenticated', 'without_grants']) {
      await pg.exec(`set role ${role}; set request.jwt.claim.sub = '${A}';`);
      await assert.rejects(pg.query(`select email from ${table}`), { code: '42501' });
      await assert.rejects(pg.query(`select refresh_ciphertext from ${table}`), { code: '42501' });
      await assert.rejects(pg.query(start, [B]), { code: '42501' });
      await assert.rejects(pg.query(`update ${table} set refresh_ciphertext='fake'`), { code: '42501' });
      await assert.rejects(pg.query(`delete from ${table}`), { code: '42501' });
      await pg.exec('reset role');
    }
    await pg.exec('set role service_role');
    await assert.rejects(pg.query(`truncate ${table}`), { code: '42501' });
    await pg.exec('reset role');
  });

  await t.test('RLS also blocks accidental client access through broad policies and future grants', async () => {
    await pg.exec(`
      grant select, insert, update, delete on ${table} to anon, authenticated;
      create policy unintended_access on ${table} for all using (true) with check (true);
    `);
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`set role ${role}`);
      assert.deepEqual((await pg.query(`select * from ${table}`)).rows, []);
      await assert.rejects(pg.query(start, [B]), { code: '42501' });
      assert.equal((await pg.query(`update ${table} set revision=gen_random_uuid()`)).affectedRows, 0);
      assert.equal((await pg.query(`delete from ${table}`)).affectedRows, 0);
      await pg.exec('reset role');
    }
    await pg.exec(`drop policy unintended_access on ${table}`);
    await pg.exec(sql);
    assert.equal(await revision(A), initial);
  });

  await pg.exec('set role service_role');
  await t.test('pending data and linked account fields must be complete and correctly typed', async () => {
    for (const patch of [
      "pending_phase='unknown'", 'pending_expires_at=null', "pending_state_hash=repeat('z',64)",
      "pending_challenge=repeat('A',42)||'='", "google_subject='incomplete'", "email='unlinked@example.invalid'",
      "pending_phase='disconnecting', pending_state_hash=null, pending_challenge=null",
    ]) {
      await assert.rejects(pg.query(`update ${table} set ${patch} where user_id=$1`, [A]), { code: '23514' });
    }
    await assert.rejects(pg.query(start, [A]), { code: '23505' });
    await assert.rejects(pg.query(start, [crypto.randomUUID()]), { code: '23503' });
    await pg.query(start, [B]);
    assert.notEqual(await revision(B), initial);
  });

  const link = `update ${table} set google_subject=$3, email=$4, refresh_ciphertext='sealed',
    scopes=array['openid','https://www.googleapis.com/auth/userinfo.email','https://www.googleapis.com/auth/calendar.app.created'], connected_at=now(),
    pending_phase=null, pending_state_hash=null, pending_challenge=null, pending_expires_at=null,
    revision=gen_random_uuid() where user_id=$1 and revision=$2 returning revision`;
  await t.test('one exchange wins the revision check and one Google subject cannot belong to both users', async () => {
    const claim = `update ${table} set pending_phase='exchanging', revision=gen_random_uuid()
      where user_id=$1 and revision=$2 and pending_phase='pending' returning revision`;
    assert.equal((await pg.query(claim, [B, initial])).affectedRows, 0);
    const claimed = (await pg.query(claim, [A, initial])).rows[0].revision;
    assert.equal((await pg.query(claim, [A, initial])).affectedRows, 0);
    assert.equal((await pg.query(link, [A, initial, 'late', 'late@example.invalid'])).affectedRows, 0);
    assert.equal((await pg.query(link, [A, claimed, 'google-a', 'a@example.invalid'])).affectedRows, 1);
    const second = await revision(B);
    await assert.rejects(pg.query(link, [B, second, 'google-a', 'other@example.invalid']), { code: '23505' });
    assert.equal((await pg.query(link, [B, second, 'google-b', 'b@example.invalid'])).affectedRows, 1);
  });

  await t.test('disconnect and account deletion remove only the intended link', async () => {
    const current = await revision(A);
    const other = await revision(B);
    const pending = await pg.query(`update ${table} set pending_phase='disconnecting',
      pending_state_hash=null, pending_challenge=null, pending_expires_at=now()+interval '1 minute',
      revision=gen_random_uuid() where user_id=$1 and revision=$2 returning google_subject, revision`, [A, current]);
    assert.equal(pending.rows[0].google_subject, 'google-a');
    const unlink = `delete from ${table} where user_id=$1 and revision=$2`;
    assert.equal((await pg.query(unlink, [A, current])).affectedRows, 0);
    assert.equal((await pg.query(unlink, [A, pending.rows[0].revision])).affectedRows, 1);
    assert.equal(await revision(B), other);
    await pg.exec('reset role');
    await pg.query('delete from auth.users where id=$1', [B]);
    assert.equal(await revision(B), undefined);
    assert.equal((await pg.query('select id from auth.users')).rows[0].id, A);
  });
});
