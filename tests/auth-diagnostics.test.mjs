import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTH_DIAGNOSTICS_KEY, AUTH_DIAGNOSTICS_LIMIT, AUTH_DIAGNOSTICS_TTL,
  createAuthDiagnostics, createAuthDiagnosticFetch, authErrorDetails,
} from '../src/services/authDiagnostics.mjs';

function fixture() {
  let time = Date.UTC(2026, 10, 19);
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const diagnostics = createAuthDiagnostics({ storage: () => storage, now: () => time, page: '123456abcdef', context: () => ({ online: true, browser: 'Chrome', os: 'Android' }) });
  return { diagnostics, storage, values, advance: amount => { time += amount; }, now: () => time };
}

test('diagnostics whitelist excludes account data, credentials, raw errors, URLs and unknown strings', () => {
  const f = fixture();
  f.diagnostics.record('restore_failed', {
    ...authErrorDetails({ name: 'AuthApiError', status: 401, code: 'refresh_token_not_found', message: 'SECRET' }),
    email: 'SECRET', password: 'SECRET', token: 'SECRET', userId: 'SECRET', body: 'SECRET', stack: 'SECRET', error: new Error('SECRET'),
    url: 'https://example.com/?token=SECRET', browser: 'SECRET', page: 'SECRET', at: 'SECRET', version: 'SECRET',
  });
  f.diagnostics.record('SECRET', { token: 'SECRET' });
  const report = f.diagnostics.report();
  assert.equal(report.events.length, 1);
  assert.equal(report.events[0].httpStatus, 401);
  assert.equal(report.events[0].errorCode, 'refresh_token_not_found');
  assert.equal(report.events[0].page, '123456abcdef');
  assert.equal(JSON.stringify(report).includes('SECRET'), false);
  assert.equal(f.values.get(AUTH_DIAGNOSTICS_KEY).includes('SECRET'), false);
});

test('diagnostics bound event count, expire on read and clear only their own storage key', () => {
  const f = fixture();
  f.values.set('sb-fixture-auth-token', 'auth'); f.values.set('goodlife-settings-user', 'settings');
  for (let i = 0; i < 200; i++) { f.advance(1); f.diagnostics.record('auth_event', { authEvent: 'TOKEN_REFRESHED', request: i }); }
  assert.equal(f.diagnostics.report().events.length, AUTH_DIAGNOSTICS_LIMIT);
  assert.equal(f.diagnostics.report().events[0].request, 120);
  f.advance(AUTH_DIAGNOSTICS_TTL + 1);
  assert.deepEqual(f.diagnostics.report().events, []);
  assert.equal(f.values.get(AUTH_DIAGNOSTICS_KEY), '[]');
  f.diagnostics.clear();
  assert.deepEqual([...f.values.keys()], ['sb-fixture-auth-token', 'goodlife-settings-user']);
});

test('stored reports are sanitized again and damaged/oversized storage never blocks logging', () => {
  const f = fixture();
  f.values.set(AUTH_DIAGNOSTICS_KEY, JSON.stringify([{ at: f.now(), step: 'restore_failed', email: 'SECRET', errorCode: 'SECRET', elapsedMs: Infinity, httpStatus: 999, page: 'SECRET' }]));
  assert.equal(JSON.stringify(f.diagnostics.report()).includes('SECRET'), false);
  for (const raw of ['broken json', '{}', 'x'.repeat(70000)]) {
    const g = fixture(); g.values.set(AUTH_DIAGNOSTICS_KEY, raw);
    g.diagnostics.record('restore_started');
    assert.equal(g.diagnostics.report().events.at(-1).step, 'restore_started');
  }
});

test('a clear in another tab does not resurrect a cached report', () => {
  const f = fixture();
  f.diagnostics.record('restore_started');
  f.storage.removeItem(AUTH_DIAGNOSTICS_KEY);
  f.diagnostics.record('session_ready', { hasSession: true });
  assert.deepEqual(f.diagnostics.report().events.map(e => e.step), ['session_ready']);
});

test('unavailable or full storage keeps new diagnostics in memory without masking login', () => {
  const unavailable = createAuthDiagnostics({ storage: () => { throw new Error('denied'); } });
  unavailable.record('restore_started'); unavailable.record('restore_timeout');
  assert.equal(unavailable.report().persistent, false);
  assert.deepEqual(unavailable.report().events.map(e => e.step), ['restore_started', 'restore_timeout']);
  const f = fixture();
  f.diagnostics.record('restore_started');
  const workingWrite = f.storage.setItem;
  f.storage.setItem = () => { throw new Error('quota'); };
  f.diagnostics.record('restore_timeout'); f.diagnostics.record('retry_clicked');
  assert.equal(f.diagnostics.report().persistent, false);
  assert.deepEqual(f.diagnostics.report().events.map(e => e.step), ['restore_started', 'restore_timeout', 'retry_clicked']);
  f.storage.setItem = workingWrite;
  assert.equal(f.diagnostics.report().persistent, true);
  assert.equal(JSON.parse(f.values.get(AUTH_DIAGNOSTICS_KEY)).length, 3);
});

test('auth fetch observes metadata only and preserves input, headers, body, signal and response identity', async () => {
  const f = fixture(), origin = 'https://fixture.supabase.co';
  const response = new Response('SECRET response token', { status: 401 });
  const input = `${origin}/auth/v1/token?grant_type=refresh_token&secret=SECRET`;
  const init = { method: 'POST', headers: { Authorization: 'SECRET', apikey: 'SECRET' }, body: 'SECRET body', signal: new AbortController().signal };
  const fetcher = createAuthDiagnosticFetch({ origin, diagnostics: f.diagnostics, now: f.now, fetcher: async (url, options) => {
    assert.equal(url, input); assert.equal(options, init); f.advance(150); return response;
  } });
  assert.equal(await fetcher(input, init), response);
  assert.equal(response.bodyUsed, false);
  const events = f.diagnostics.report().events;
  assert.deepEqual(events.map(e => e.step), ['http_started', 'http_finished']);
  assert.equal(events[1].elapsedMs, 150); assert.equal(events[1].httpStatus, 401);
  assert.equal(events[0].operation, 'token'); assert.equal(events[0].method, 'POST');
  assert.equal(JSON.stringify(events).includes('SECRET'), false);
});

test('other hosts, records, tutor and storage requests are not logged', async () => {
  const f = fixture(), origin = 'https://fixture.supabase.co';
  const response = new Response('{}');
  const fetcher = createAuthDiagnosticFetch({ origin, diagnostics: f.diagnostics, fetcher: async () => response });
  for (const input of [`${origin}/rest/v1/records?user_id=SECRET`, `${origin}/functions/v1/english-tutor`, `${origin}/storage/v1/object/SECRET`, 'https://other.supabase.co/auth/v1/token', 'relative-url']) assert.equal(await fetcher(input), response);
  assert.deepEqual(f.diagnostics.report().events, []);
});

test('slow and rejected requests are distinguishable, timers clear, failures preserve the original error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(); let reject;
  const pending = new Promise((_resolve, no) => { reject = no; });
  const fetcher = createAuthDiagnosticFetch({ origin: 'https://fixture.supabase.co', diagnostics: f.diagnostics, now: f.now, fetcher: () => pending });
  const request = fetcher('https://fixture.supabase.co/auth/v1/token', { method: 'POST' });
  f.advance(12000); t.mock.timers.tick(12000);
  assert.deepEqual(f.diagnostics.report().events.map(e => e.step), ['http_started', 'http_slow']);
  const error = new TypeError('SECRET request body');
  const assertion = assert.rejects(request, received => received === error);
  reject(error); await assertion;
  t.mock.timers.tick(30000);
  assert.equal(f.diagnostics.report().events.length, 3);
  assert.equal(f.diagnostics.report().events.at(-1).errorKind, 'network');
  assert.equal(JSON.stringify(f.diagnostics.report()).includes('SECRET'), false);
});

test('broken diagnostic hooks never change a successful request', async () => {
  const response = new Response('ok');
  const fetcher = createAuthDiagnosticFetch({ origin: 'https://fixture.supabase.co', diagnostics: { record() { throw new Error('logging failed'); } }, fetcher: async () => response });
  assert.equal(await fetcher('https://fixture.supabase.co/auth/v1/user'), response);
});
