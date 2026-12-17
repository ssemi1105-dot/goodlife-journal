import assert from 'node:assert/strict';
import test from 'node:test';
import { createTftHandler } from '../supabase/functions/tft-history/handler.mjs';

const origin = 'https://journal.example.invalid';
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const status = { action: 'status' };
const save = { action: 'save', gameName: '첫사람', tagLine: 'KR1' };
const other = { ...save, gameName: '두사람' };
const calendar = { action: 'calendar', enabled: true };
const sync = { action: 'sync', older: false };
const match = id => ({ match_id: 'KR_' + id, played_at: '2026-12-17T01:00:00.000Z', queue_id: 1100, placement: id });

function fixture() {
  let now = Date.parse('2026-12-17T02:00:00Z');
  const time = () => new Date(now).toISOString();
  const env = {
    SUPABASE_URL: 'https://db.example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'mock-server-key',
    GOOGLE_CALENDAR_APP_ORIGIN: origin,
    RIOT_TFT_API_KEY: 'mock-riot-key', RIOT_TFT_USER_IDS: [A, B].join(','),
  };
  const profiles = new Map(), matches = new Map(), trace = [], calls = [];
  const gate = { id: 1, available_at: time() };
  const options = {};
  const tables = { tft_profiles: profiles, tft_matches: matches, tft_sync_gate: new Map([[1, gate]]) };
  // Snapshot reads + conditional updates like the handler's PostgREST calls.
  function from(table) {
    let fields = '*', op = 'read', patch, start = 0, end;
    const where = {}, filters = [], order = [];
    function run(single) {
      trace.push({ table, op, where, patch });
      const rows = tables[table];
      let selected = [...rows.values()].filter(row => filters.every(predicate => predicate(row)));
      if (op === 'insert') {
        if (rows.has(patch.user_id)) return { error: { code: '23505', message: 'private insert' } };
        const row = { calendar_enabled: false, puuid: null, sync_started_at: null, last_synced_at: null,
          updated_at: time(), next_start: null, ...patch };
        rows.set(row.user_id, row);
        selected = [row];
      }
      if (op === 'update') selected.forEach(row => Object.assign(row, patch));
      for (const [key, sign] of order) selected.sort((a, b) => a[key] === b[key] ? 0 : a[key] > b[key] ? sign : -sign);
      const data = selected.slice(start, end).map(row => fields === '*' ? { ...row }
        : Object.fromEntries(fields.split(',').map(key => [key, row[key]])));
      return { data: single ? data[0] ?? null : data, count: selected.length };
    }
    return {
      select(value = '*') { fields = value; return this; },
      insert(value) { op = 'insert'; patch = value; return this; },
      update(value) { op = 'update'; patch = value; return this; },
      eq(key, value) { where[key] = value; filters.push(row => row[key] === value); return this; },
      is(key, value) { return this.eq(key, value); },
      lt(key, value) { filters.push(row => row[key] < value); return this; },
      lte(key, value) { filters.push(row => row[key] <= value); return this; },
      order(key, { ascending = true } = {}) { order.unshift([key, ascending ? 1 : -1]); return this; },
      range(lo, hi) { start = lo; end = hi + 1; return this; },
      async maybeSingle() { return run(true); },
      then(resolve, reject) { return Promise.resolve(run(false)).then(resolve, reject); },
    };
  }
  async function rpc(name, args) {
    assert.equal(name, 'finish_tft_sync');
    const { p_user_id: uid, p_sync_started_at: stamp, p_puuid: puuid, p_matches, p_next_start } = args;
    const row = profiles.get(uid);
    if (!stamp || row?.sync_started_at !== stamp || (row.puuid && row.puuid !== puuid)) return { data: false };
    if ([...profiles.values()].some(r => r.user_id !== uid && r.puuid === puuid)) {
      return { error: { code: '23505', message: 'private account ' + puuid } };
    }
    Object.assign(row, { puuid, sync_started_at: null, next_start: p_next_start, last_synced_at: time(), updated_at: time() });
    for (const m of p_matches) matches.set(uid + m.match_id, { ...m, user_id: uid });
    return { data: true };
  }
  const auth = {
    async getUser(token) {
      const id = { alice: A, bob: B, anonymous: A }[token];
      return id ? { data: { user: { id, is_anonymous: token === 'anonymous' } } } : { error: new Error('private auth') };
    },
  };
  const handler = createTftHandler({
    createClient: () => ({ from, auth, rpc }), env: key => env[key], now: () => now,
    async fetchBatch(args) {
      calls.push(args);
      if (options.fetch) return options.fetch(args);
      const first = args.gameName === save.gameName;
      return { puuid: first ? 'hidden-one' : 'hidden-two', matches: [match(first ? 1 : 2)],
        hasMore: true, nextStart: 15, overlap: false };
    },
  });
  const request = (body, token = 'alice', source = origin, method = 'POST') => handler(
    new Request(env.SUPABASE_URL + '/functions/v1/tft-history', {
      method, headers: { origin: source, 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }));
  async function post(body, token = 'alice', expected = 200) {
    const response = await request(body, token);
    const data = await response.json();
    const raw = JSON.stringify(data);
    assert.equal(response.status, expected, raw);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(raw, /mock-server-key|mock-riot-key|private|hidden-|puuid|user_id|11111111-|22222222-/i);
    if (expected !== 200) assert.doesNotMatch(raw, /첫사람|두사람|KR1|KR_/);
    return data;
  }
  return { calls, env, gate, matches, options, post, profiles, request, trace, advance(ms) { now += ms; } };
}

test('TFT requires the app origin and a verified non-anonymous session before accessing storage', async () => {
  const { post, request, trace } = fixture();
  assert.equal((await request(undefined, '', origin, 'OPTIONS')).status, 204);
  for (const source of ['', 'null', origin + '.other.invalid']) {
    const result = await request(save, 'alice', source);
    assert.equal(result.status, 403);
    assert.equal(result.headers.has('access-control-allow-origin'), false);
  }
  for (const token of ['', 'bad', 'anonymous']) await post(save, token, 401);
  assert.equal(trace.length, 0);
});

test('TFT rejects malformed actions, ownership overrides and client-provided secrets', async () => {
  const { post, profiles, calls } = fixture();
  for (const body of ['{', [status], null, {}, { action: 'delete' }, { ...status, user_id: B }, { ...save, puuid: 'fake' },
    { ...calendar, userId: B }, { ...sync, apiKey: 'mock-riot-key' }, { ...calendar, enabled: 1 },
    { ...sync, older: 'false' }, { ...save, gameName: '  ' }, { ...save, tagLine: 'KR#1' }]) {
    await post(body, 'alice', 400);
  }
  assert.equal(profiles.size, 0);
  assert.equal(calls.length, 0);
});

test('owner can save an ID while waiting for server setup without any Riot requests', async () => {
  const { env, calls, post, profiles } = fixture();
  assert.deepEqual(await post(status), { ready: true, profile: null, matches: [] });
  env.RIOT_TFT_USER_IDS = B;
  assert.equal((await post(save)).ready, false);
  assert.equal(profiles.get(A).calendar_enabled, false);
  await post(sync, 'alice', 503);
  env.RIOT_TFT_USER_IDS = '';
  await post(sync, 'alice', 503);
  env.RIOT_TFT_USER_IDS = A;
  env.RIOT_TFT_API_KEY = '';
  await post(sync, 'alice', 503);
  assert.equal(calls.length, 0);
});

test('owner-scoped imports and calendar updates keep both accounts separate behind a shared quota', async () => {
  const { post, profiles, matches, calls, trace, advance, env } = fixture();
  await post(save);
  await post(other, 'bob');
  await post(calendar);
  assert.equal(profiles.get(A).calendar_enabled, true);
  assert.equal(profiles.get(B).calendar_enabled, false);
  const alice = await post(sync);
  assert.equal(alice.retryAfter, 30);
  assert.equal(calls[0].apiKey, env.RIOT_TFT_API_KEY);
  assert.equal(calls[0].gameName, save.gameName);
  assert.equal(alice.matches.length, 1);
  assert.doesNotMatch(JSON.stringify(alice), /두사람/);
  assert.deepEqual((await post(status, 'bob')).matches, []);
  assert.equal((await post(sync, 'bob', 429)).retryAfter, 30);
  assert.equal(calls.length, 1);
  advance(31_000);
  const bob = await post(sync, 'bob');
  assert.doesNotMatch(JSON.stringify(bob), /첫사람/);
  assert.notDeepEqual(bob.matches, alice.matches);
  assert.deepEqual((await post(status)).matches, alice.matches);
  assert.equal(matches.size, 2);
  await post(other, 'alice', 409);
  assert.equal(profiles.get(A).game_name, save.gameName);
  for (const query of trace.filter(row => row.table !== 'tft_sync_gate')) {
    assert.ok([A, B].includes(query.op === 'insert' ? query.patch.user_id : query.where.user_id));
  }
});

test('older pages continue the saved cursor for the same identity and stop when history ends', async () => {
  const { post, profiles, options, advance } = fixture();
  await post(save);
  await post(sync);
  advance(31_000);
  options.fetch = async args => {
    assert.equal(args.start, 15);
    assert.equal(args.puuid, 'hidden-one');
    assert.deepEqual([...args.knownIds], ['KR_1']);
    return { puuid: args.puuid, matches: [match(3)], hasMore: false, nextStart: 16, overlap: false };
  };
  assert.equal((await post({ ...sync, older: true })).matches.length, 2);
  assert.equal(profiles.get(A).next_start, null);
});

test('upstream 429 blocks both owners for Retry-After and clears the failed lease without leaking details', async () => {
  const { post, options, advance, calls, profiles, matches } = fixture();
  await post(save);
  await post(other, 'bob');
  options.fetch = async () => { throw Object.assign(new Error('private mock-riot-key 첫사람'), {
    code: 'RIOT_RATE_LIMIT', retryAfter: 95,
  }); };
  await post(sync, 'alice', 429);
  assert.equal(profiles.get(A).sync_started_at, null);
  assert.equal(matches.size, 0);
  options.fetch = null;
  advance(60_000);
  await post(sync, 'bob', 429);
  assert.equal(calls.length, 1);
  advance(36_000);
  await post(sync, 'bob');
  assert.equal(calls.length, 2);
});

test('another owner cannot bind the same Riot player or learn who already imported it', async () => {
  const { post, profiles, matches, advance } = fixture();
  await post(save);
  await post(sync);
  advance(31_000);
  await post(save, 'bob');
  assert.deepEqual(await post(sync, 'bob', 409), { error: 'CONFLICT' });
  assert.equal(profiles.get(B).sync_started_at, null);
  assert.equal(profiles.get(B).puuid, null);
  assert.equal(matches.size, 1);
  await post(other, 'bob');
  assert.equal(profiles.get(B).game_name, other.gameName);
});

test('stale responses cannot commit or release a replacement lease', async () => {
  const { post, options, profiles, matches, advance } = fixture();
  await post(save);
  const first = Promise.withResolvers(), started = Promise.withResolvers();
  options.fetch = () => { started.resolve(); return first.promise; };
  const previous = post(sync, 'alice', 409);
  await started.promise;
  await post(other, 'alice', 409);
  await post(sync, 'alice', 409);
  advance(91_000);
  const latest = Promise.withResolvers(), reclaimed = Promise.withResolvers();
  options.fetch = () => { reclaimed.resolve(); return latest.promise; };
  const current = post(sync);
  await reclaimed.promise;
  const lease = profiles.get(A).sync_started_at;
  first.resolve({ puuid: 'hidden-one', matches: [match(1)], hasMore: false });
  await previous;
  assert.equal(matches.size, 0);
  assert.ok(lease && profiles.get(A).sync_started_at === lease);
  latest.resolve({ puuid: 'hidden-one', matches: [match(2)], hasMore: false });
  assert.deepEqual((await current).matches, [match(2)]);
  assert.equal(profiles.get(A).sync_started_at, null);
});

test('status pages through all stored owner matches, projecting only public fields', async () => {
  const { post, matches, trace } = fixture();
  await post(save);
  trace.length = 0;
  for (let i = 0; i < 505; i++) {
    const result = { ...match(1), match_id: 'KR_' + i };
    matches.set(A + i, { ...result, user_id: A, created_at: 'private' });
    matches.set(B + i, { ...result, user_id: B, placement: 8 });
  }
  const snapshot = await post(status);
  assert.equal(snapshot.matches.length, 505);
  assert.equal(new Set(snapshot.matches.map(m => m.match_id)).size, 505);
  assert.ok(snapshot.matches.every(m => m.placement === 1));
  assert.equal(trace.filter(query => query.table === 'tft_matches' && query.where.user_id === A).length, 2);
});
