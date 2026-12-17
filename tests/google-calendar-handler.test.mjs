import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { A, B, calendarBackend } from './helpers/googleCalendarFixture.mjs';

const origin = 'https://journal.example.invalid';
const verifier = 'v'.repeat(43);
const hash = (text, encoding) => createHash('sha256').update(text).digest(encoding);
const challenge = hash(verifier, 'base64url');
const status = { action: 'status' };
const disconnect = { action: 'disconnect' };
const fail = error => ({ error });

function fixture() {
  const backend = calendarBackend(origin);
  const { env, handler } = backend;
  const request = (body, token = 'alice', options = {}) => {
    const { method = 'POST', headers = {} } = options;
    return handler(new Request(env.SUPABASE_URL + '/functions/v1/google-calendar-connect', {
      method,
      headers: { origin, authorization: 'Bearer ' + token, 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }));
  };
  async function post(body, token = 'alice', expected = 200, options) {
    const response = await request(body, token, options);
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    return data;
  }
  async function start(token = 'alice', overrides = {}) {
    const data = await post({ action: 'start', challenge, ...overrides }, token);
    assert.deepEqual(Object.keys(data), ['authorizationUrl']);
    const params = new URL(data.authorizationUrl).searchParams;
    assert.equal(params.get('redirect_uri'), origin + '/google-calendar-callback.html');
    assert.equal(params.get('code_challenge'), challenge);
    return { action: 'complete', state: params.get('state'), code: token, verifier };
  }
  return { ...backend, post, start, request };
}

test('exact-origin CORS, methods, validated bearer sessions and bounded JSON guard every action', async () => {
  const { db, authCalls, request, post, env } = fixture();
  const preflight = await request(undefined, '', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/);
  for (const untrusted of ['', 'null', origin + '.other.invalid']) {
    const result = await request(status, 'alice', { headers: { origin: untrusted } });
    assert.equal(result.status, 403);
    assert.equal(result.headers.has('access-control-allow-origin'), false);
  }
  assert.equal((await request(undefined, '', { method:'GET' })).status, 405);
  assert.deepEqual(authCalls, []);
  for (const token of ['', 'invalid', 'anonymous']) {
    assert.deepEqual(await post(status, token, 401), fail('unauthorized'));
  }
  assert.deepEqual(authCalls, ['invalid', 'anonymous']);
  for (const body of ['{', [status], {action:'unknown'}, { ...status, text:'한'.repeat(3000) }]) {
    assert.deepEqual(await post(body, 'alice', 400), fail('invalid_request'));
  }
  assert.deepEqual(await post(status, 'alice', 400, { headers: { 'content-type':'text/plain' } }), fail('invalid_request'));
  env.GOOGLE_CALENDAR_APP_ORIGIN = 'http://journal.example.invalid';
  assert.equal((await request(status)).status, 403);
  assert.equal(db.log.length, 0);
});

test('connection uses the JWT owner and server redirect, stores no verifier or plaintext grant and exposes only status', async () => {
  const { db, start, google, post } = fixture();
  const spoof = { userId:B, user_id:B, redirectUri:'https://other.example.invalid/callback' };
  const finish = await start('alice', spoof);
  assert.match(finish.state, /^[\w-]{43}$/);
  const pending = db.rows.get(A);
  assert.equal(pending.pending_state_hash, hash(finish.state, 'hex'));
  assert.equal(pending.pending_challenge, challenge);
  assert.ok(!JSON.stringify(pending).includes(verifier) && !JSON.stringify(pending).includes(finish.state));
  assert.deepEqual(await post({ ...finish, ...spoof }), { connected:true });
  assert.equal(google.exchanges[0].code_verifier, verifier);
  assert.equal(google.exchanges[0].redirect_uri, origin + '/google-calendar-callback.html');
  const saved = db.rows.get(A);
  assert.equal(saved.google_subject, 'sub-alice');
  assert.equal(saved.pending_phase, null);
  assert.ok(saved.refresh_ciphertext);
  assert.doesNotMatch(JSON.stringify(saved), /access-alice|refresh-alice|mock-secret|mock-server-key/);
  assert.equal(db.rows.has(B), false);
  assert.deepEqual(await post({ ...status, ...spoof }), { configured:true, connected:true, email:'alice@example.invalid',
    connectedAt:saved.connected_at, sync: { enabled:false, lastSyncedAt:null } });
  assert.equal(db.log.at(-1).fields, 'user_id,email,connected_at,sync_enabled,sync_last_at');
  assert.deepEqual(await post({ ...status, userId:A }, 'bob'), { configured:true, connected:false });
  await post({ ...disconnect, userId:A }, 'bob');
  assert.equal(db.rows.get(A), saved);
  assert.ok(db.log.every(entry => entry.table === 'google_calendar_connections'));
  assert.ok(db.log.filter(entry => ['delete','update'].includes(entry.op)).every(entry => entry.where.user_id && entry.where.revision));
});

test('a pending flow requires the correct owner, latest state, verifier and ten-minute window', async () => {
  const { db, start, post, advance, google } = fixture();
  assert.deepEqual(await post({ action:'start', challenge:'bad' }, 'alice', 400), fail('invalid_request'));
  const old = await start();
  const current = await start();
  assert.notEqual(current.state, old.state);
  await start('bob');
  assert.deepEqual(await post(current, 'bob', 400), fail('expired'));
  assert.deepEqual(await post(old, 'alice', 400), fail('expired'));
  assert.deepEqual(await post({ ...current, verifier:'x'.repeat(43) }, 'alice', 400), fail('expired'));
  assert.deepEqual(await post({ ...current, code:'' }, 'alice', 400), fail('invalid_request'));
  advance(600_000);
  assert.deepEqual(await post(current, 'alice', 400), fail('expired'));
  assert.equal(google.exchanges.length, 0);
  const fresh = await start();
  await post(disconnect);
  assert.equal(db.rows.has(A), false);
  assert.deepEqual(await post(fresh, 'alice', 400), fail('expired'));
  assert.equal(google.exchanges.length, 0);
});

test('simultaneous callbacks exchange one code and a completed callback cannot be replayed', async () => {
  const { start, request, google, post } = fixture();
  const finish = await start();
  const responses = await Promise.all([request(finish), request(finish)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200,409]);
  assert.deepEqual(await responses.find(r => r.status === 409).json(), fail('busy'));
  assert.deepEqual(await post(finish, 'alice', 400), fail('expired'));
  assert.equal(google.exchanges.length, 1);
});

test('an expired exchange lease cannot overwrite or clear a newer attempt', async () => {
  const { start, post, advance, google, db } = fixture();
  const wait = Promise.withResolvers();
  const claimed = Promise.withResolvers();
  google.onExchange = () => { claimed.resolve(); return wait.promise; };
  const inFlight = post(await start(), 'alice', 409);
  await claimed.promise;
  assert.deepEqual(await post(disconnect, 'alice', 409), fail('busy'));
  advance(90_001);
  const latest = await start();
  wait.resolve();
  assert.deepEqual(await inFlight, fail('busy'));
  assert.equal(db.rows.get(A).pending_state_hash, hash(latest.state, 'hex'));
  await post(latest);
});

test('denied consent, switching identity and duplicate-account attempts leave the original link usable', async () => {
  const { db, start, post, google } = fixture();
  await post(await start());
  const original = db.rows.get(A);
  for (const [code, http, expected] of [['denied',400,'invalid_grant'], ['bob',409,'account_mismatch']]) {
    const attempt = { ...await start(), code };
    assert.deepEqual(await post(attempt, 'alice', http), fail(expected));
    assert.equal(db.rows.get(A).refresh_ciphertext, original.refresh_ciphertext);
    assert.equal(db.rows.get(A).pending_phase, null);
    assert.deepEqual(await post(attempt, 'alice', 400), fail('expired'));
  }
  assert.deepEqual(await post({ ...await start('bob'), code:'alice' }, 'bob', 409), fail('conflict'));
  assert.equal(db.rows.has(B), false);
  assert.deepEqual(google.revoked, []);
  await post(await start('bob'), 'bob');
  await post({ ...await start(), code:'renewed' });
  assert.notEqual(db.rows.get(A).refresh_ciphertext, original.refresh_ciphertext);
  assert.deepEqual(await post(disconnect, 'alice', 409), fail('connection_changed'));
  assert.deepEqual(await post({ ...disconnect, connectedAt:db.rows.get(A).connected_at }), { revoked:true });
  assert.deepEqual(google.revoked, ['refresh-renewed']);
  assert.equal(db.rows.has(A), false);
  assert.equal(db.rows.get(B).google_subject, 'sub-bob');
});

test('an unavailable revocation endpoint still clears the local link and reports manual revocation', async () => {
  const { db, start, post, google } = fixture();
  await post(await start());
  const wait = Promise.withResolvers();
  const claimed = Promise.withResolvers();
  google.onRevoke = async () => { claimed.resolve(); await wait.promise; throw new Error('offline'); };
  const inFlight = post({ ...disconnect, connectedAt:db.rows.get(A).connected_at });
  await claimed.promise;
  assert.equal(db.rows.get(A).pending_phase, 'disconnecting');
  assert.deepEqual(await post({action:'start', challenge}, 'alice', 409), fail('busy'));
  assert.deepEqual(await post(disconnect, 'alice', 409), fail('busy'));
  wait.resolve();
  assert.deepEqual(await inFlight, { revoked:false });
  assert.deepEqual(await post(status), { connected:false, configured:true });
  assert.deepEqual(await post(disconnect), { revoked:true });
  assert.deepEqual(google.revoked, ['refresh-alice']);
});

test('OAuth cancellation checks the current owner, state and PKCE proof, without blocking the previous grant', async () => {
  const { db, post, start, google } = fixture();
  const cancel = ({ state, verifier }) => ({ action:'cancel', state, verifier });
  const initial = await start();
  await post(cancel(initial));
  assert.equal(db.rows.has(A), false);
  await post(await start());
  const original = db.rows.get(A);
  const old = cancel(await start()), current = cancel(await start());
  assert.deepEqual(await post(old, 'alice', 400), fail('expired'));
  assert.deepEqual(await post(current, 'bob', 400), fail('expired'));
  assert.deepEqual(await post({ ...current, verifier:'n'.repeat(43) }, 'alice', 400), fail('expired'));
  assert.equal(db.rows.get(A).pending_phase, 'pending');
  assert.deepEqual(await post(current), {cancelled:true});
  const linked = db.rows.get(A);
  assert.equal(linked.pending_phase, null);
  assert.equal(linked.refresh_ciphertext, original.refresh_ciphertext);
  assert.deepEqual(await post(current, 'alice', 400), fail('expired'));
  assert.equal(google.exchanges.length, 1);
  assert.deepEqual(google.revoked, []);
});

test('missing server configuration and storage errors never leak credentials or infrastructure details', async () => {
  const { db, env, post } = fixture();
  env.GOOGLE_CALENDAR_ENCRYPTION_KEY = '';
  assert.deepEqual(await post(status), { connected:false, configured:false });
  assert.deepEqual(await post({action:'start', challenge}, 'alice', 503), fail('config_error'));
  db.error = 'PGRST205';
  assert.deepEqual(await post(status, 'alice', 503), fail('config_error'));
  db.error = 'XX000';
  assert.deepEqual(await post(status, 'alice', 503), fail('database_error'));
});
