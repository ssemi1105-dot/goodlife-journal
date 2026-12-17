import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { PGlite } = require(process.env.PGLITE_PACKAGE || '@electric-sql/pglite');
const migration = new URL('../supabase/migrations/202612170004_tft_history.sql', import.meta.url);
const a = crypto.randomUUID(), b = crypto.randomUUID();
const denied = { code: '42501' };
const lease = '2026-12-18T03:00:00.123Z', later = '2026-12-18T03:12:00.123Z';
const match = (id, placement, played_at = '2026-12-17T15:00:00Z') => ({
  match_id: 'KR_' + id, played_at, placement, queue_id: 1100,
});

test('TFT stores owner-only imports and projects opted-in days', async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const sql = await readFile(migration, 'utf8');
  const rows = async (query, ...values) => (await pg.query(query, values)).rows;
  const as = async (role, action) => {
    await pg.exec('set role ' + role);
    try { await action(); } finally { await pg.exec('reset role'); }
  };
  const server = action => as('service_role', action);
  const add = uid => rows(`insert into public.tft_profiles (user_id, game_name, tag_line, sync_started_at)
    values ($1, '테스트', 'KR1', $2) returning calendar_enabled`, uid, lease);
  const finish = async (uid, stamp, puuid, next, matches) =>
    (await rows('select public.finish_tft_sync($1,$2,$3,$4,$5) as ok',
      uid, stamp, puuid, next, JSON.stringify(matches)))[0].ok;
  const details = uid => rows('select match_id, placement from public.tft_matches where user_id=$1 order by match_id', uid);
  const enable = (uid, value) => rows('update public.tft_profiles set calendar_enabled=$2 where user_id=$1', uid, value);
  const days = uid => rows(`select id, user_id, category_id, title, data, to_char(occurred_on, 'YYYY-MM-DD') as day
      from public.tft_calendar_days where user_id=$1 order by occurred_on`, uid);
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create role without_grants;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${a}'), ('${b}');
    alter default privileges in schema public grant all on tables to public, anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to public, anon, authenticated;
  `);
  await pg.exec(sql);

  await t.test('one conditional quota claim wins across users and migration retries', async () => {
    const claim = () => rows(`update public.tft_sync_gate set available_at=now()+interval '1 day'
      where id=1 and available_at <= now() returning id`);
    await server(async () => {
      assert.deepEqual(await claim(), [{ id: 1 }]);
      assert.deepEqual(await claim(), []);
      await assert.rejects(rows('delete from public.tft_sync_gate'), denied);
      await assert.rejects(rows('insert into public.tft_sync_gate(id) values (2)'), denied);
    });
    await pg.exec(sql);
    await server(async () => assert.deepEqual(await claim(), []));
  });

  await t.test('only the current lease can commit a complete batch for its owner', () => server(async () => {
    assert.deepEqual(await add(a), [{ calendar_enabled: false }]);
    await add(b);
    await assert.rejects(add(crypto.randomUUID()), { code: '23503' });
    assert.equal(await finish(a, later, 'p1', 15, [match(1, 1)]), false);
    assert.equal(await finish(a, lease, null, 15, []), false);
    assert.equal(await finish(a, lease, 'p1', 15, {}), false);
    assert.equal(await finish(a, lease, 'p1', 15, [
      { ...match(1, 8, '2026-12-17T14:59:59.999Z'), queue_id: 1090 },
      { ...match(2, 1), user_id: b, opponents: ['not stored'] },
      match(3, 4), match(4, 5), match(4, 1),
    ]), true);
    assert.equal(await finish(a, lease, 'p1', 30, [match(9, 1)]), false);
    assert.equal(await finish(a, null, 'p1', 30, []), false);
    assert.deepEqual(await details(b), []);
    assert.deepEqual(await details(a), [8, 1, 4, 5].map((placement, i) => ({ match_id: 'KR_' + (i + 1), placement })));
    await assert.rejects(finish(b, lease, 'p1', null, []), { code: '23505' });
    assert.equal(await finish(b, lease, 'p2', null, [match(2, 7)]), true);
    assert.deepEqual(await details(b), [{ match_id: 'KR_2', placement: 7 }]);
    await assert.rejects(rows('update public.tft_matches set placement=1'), denied);
    await assert.rejects(rows('delete from public.tft_matches'), denied);
    assert.deepEqual(await days(a), []);
    assert.deepEqual(await days(b), []);
  }));

  await t.test('invalid imports roll back the checkpoint and every row', () => server(async () => {
    await rows('update public.tft_profiles set sync_started_at=$2 where user_id=$1', a, later);
    assert.equal(await finish(a, later, 'new_account', null, [match(5, 2)]), false);
    for (const invalid of [match(6, 0), match(6, 9), match('oops', 1), { ...match(6, 1), queue_id: 1160 }]) {
      await assert.rejects(finish(a, later, 'p1', null, [match(5, 2), invalid]), { code: '23514' });
    }
    assert.equal((await details(a)).length, 4);
    assert.deepEqual(await rows(`select next_start, sync_started_at=$2 as same, last_synced_at is not null as synced
      from public.tft_profiles where user_id=$1`, a, later), [{ next_start: 15, same: true, synced: true }]);
  }));

  await t.test('KST days contain only counts and keep distinct stable IDs across opt-out and import', () => server(async () => {
    await enable(a, true);
    const before = await days(a);
    assert.equal(before.length, 2);
    assert.notEqual(before[0].id, before[1].id);
    assert.deepEqual(before[0], { id: before[0].id, user_id: a, category_id: '__tft_day', title: '롤체',
      day: '2026-12-17', data: { games: 1, top4: 0, wins: 0 } });
    assert.deepEqual(before[1].data, { games: 3, top4: 2, wins: 1 });
    assert.equal(before[1].day, '2026-12-18');
    assert.deepEqual(await days(b), []);
    await enable(b, true);
    const [other] = await days(b);
    assert.notEqual(other.id, before[1].id);
    await enable(a, false);
    assert.deepEqual(await days(a), []);
    assert.deepEqual(await days(b), [other]);
    assert.equal(await finish(a, later, 'p1', null, [match(3, 1), match(5, 1)]), true);
    assert.equal((await details(a)).length, 5);
    await enable(a, true);
    const after = await days(a);
    assert.equal(after[1].id, before[1].id);
    assert.deepEqual(after[1].data, { games: 4, top4: 3, wins: 2 });
  }));

  await t.test('table, column, view and function grants are server-only after migration retries', async () => {
    await pg.exec(`
      grant select(puuid) on public.tft_profiles to public;
      grant select(data) on public.tft_calendar_days to anon;
      grant update(available_at) on public.tft_sync_gate to authenticated;
      grant execute on function public.finish_tft_sync(uuid,timestamptz,text,integer,jsonb) to authenticated;
    `);
    await pg.exec(sql);
    for (const role of ['anon', 'authenticated', 'without_grants']) {
      await as(role, async () => {
        await assert.rejects(rows('select puuid from public.tft_profiles'), denied);
        await assert.rejects(rows('select data from public.tft_calendar_days'), denied);
        await assert.rejects(details(a), denied);
        await assert.rejects(rows('update public.tft_sync_gate set available_at=now()'), denied);
        await assert.rejects(enable(a, true), denied);
        await assert.rejects(finish(b, lease, 'p2', null, []), denied);
      });
    }
  });

  await t.test('restrictive RLS and invoker view survive accidental grants and permissive policies', async () => {
    for (const table of ['tft_profiles', 'tft_matches', 'tft_sync_gate']) {
      await pg.exec(`grant all on public.${table} to anon, authenticated;
        create policy unexpected on public.${table} for all using (true) with check (true);`);
    }
    await pg.exec('grant select on public.tft_calendar_days to anon, authenticated');
    for (const role of ['anon', 'authenticated']) {
      await as(role, async () => {
        assert.deepEqual(await rows('select * from public.tft_profiles'), []);
        assert.deepEqual(await rows('select * from public.tft_sync_gate'), []);
        assert.deepEqual(await details(a), []);
        assert.deepEqual(await days(b), []);
        await assert.rejects(add(a), denied);
        assert.deepEqual(await rows('delete from public.tft_profiles returning user_id'), []);
      });
    }
    await pg.exec(sql);
  });

  await t.test('unlink and account deletion cascade only through the selected account', async () => {
    await server(async () => {
      await rows('delete from public.tft_profiles where user_id=$1', a);
      assert.deepEqual(await details(a), []);
      assert.deepEqual(await days(a), []);
      assert.equal((await details(b)).length, 1);
    });
    await rows('delete from auth.users where id=$1', b);
    assert.deepEqual(await rows('select * from public.tft_profiles'), []);
    assert.deepEqual(await rows('select * from public.tft_matches'), []);
  });
});
