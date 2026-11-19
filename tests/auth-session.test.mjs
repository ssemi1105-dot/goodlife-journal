import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTH_RESTORE_TIMEOUT_MS, observeAuthSession, authStorageKey, clearLocalAuth } from '../src/services/authSession.mjs';

function fixture() {
  let callback, resolve, reject, unsubscribed = false;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  const auth = { getSession: () => promise, onAuthStateChange(fn) { callback = fn; return { data: { subscription: { unsubscribe() { unsubscribed = true; } } } }; } };
  return { auth, resolve, reject, emit: (event, session) => callback(event, session), unsubscribed: () => unsubscribed };
}
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };

test('unresolved session restore stops blocking after 12 seconds without discarding credentials; late success recovers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), sessions = [], errors = [];
  const stop = observeAuthSession(f.auth, { onSession: value => sessions.push(value), onError: code => errors.push(code) });
  t.mock.timers.tick(AUTH_RESTORE_TIMEOUT_MS - 1);
  assert.deepEqual(errors, []); assert.deepEqual(sessions, []);
  t.mock.timers.tick(1);
  assert.deepEqual(errors, ['AUTH_RESTORE_TIMEOUT']); assert.deepEqual(sessions, []);
  const session = { user: { id: 'owner' } };
  f.resolve({ data: { session }, error: null }); await settle();
  assert.deepEqual(sessions, [session]); stop(); assert.ok(f.unsubscribed());
});

test('synchronous auth events win over stale getSession, including sign-out and account changes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), sessions = [], errors = [];
  const stop = observeAuthSession(f.auth, { onSession: value => sessions.push(value), onError: code => errors.push(code) });
  const first = { user: { id: 'first' } }, second = { user: { id: 'second' } };
  assert.equal(f.emit('SIGNED_IN', first), undefined, 'callback does not await any Supabase operation');
  f.emit('SIGNED_OUT', null); f.resolve({ data: { session: first } }); await settle();
  assert.deepEqual(sessions, [first, null]);
  f.emit('SIGNED_IN', second); t.mock.timers.tick(30000);
  assert.deepEqual(sessions, [first, null, second]); assert.deepEqual(errors, []); stop();
});

test('returned and thrown errors provide recovery, and a normal signed-out result shows login immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const mode of ['returned-error', 'rejected', 'signed-out']) {
    const f = fixture(), sessions = [], errors = [];
    const stop = observeAuthSession(f.auth, { onSession: value => sessions.push(value), onError: code => errors.push(code) });
    if (mode === 'rejected') f.reject(new Error('private token text must not be exposed'));
    else f.resolve({ data: { session: null }, error: mode === 'returned-error' ? new Error('private') : null });
    await settle(); t.mock.timers.tick(30000);
    assert.deepEqual(sessions, mode === 'signed-out' ? [null] : []);
    assert.deepEqual(errors, mode === 'signed-out' ? [] : ['AUTH_RESTORE_FAILED']); stop();
  }
});

test('unmount cancels timer and ignores late results/events', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), calls = [];
  const stop = observeAuthSession(f.auth, { onSession: value => calls.push(value), onError: code => calls.push(code) });
  stop(); f.resolve({ data: { session: { user: { id: 'old' } } } }); f.emit('SIGNED_IN', {});
  await settle(); t.mock.timers.tick(30000);
  assert.deepEqual(calls, []); assert.ok(f.unsubscribed());
});

test('explicit local recovery removes only this project auth keys, preserving settings, drafts and other projects', () => {
  const key = authStorageKey('https://jllhaavazvyjjfqgnylb.supabase.co');
  assert.equal(key, 'sb-jllhaavazvyjjfqgnylb-auth-token');
  const data = new Map([[key, 'session'], [`${key}-code-verifier`, 'pkce'], [`${key}-user`, 'user'],
    ['goodlife-settings-owner', '{}'], ['goodlife-tutor-draft-owner', 'unsent'], ['sb-other-auth-token', 'other']]);
  clearLocalAuth({ removeItem: name => data.delete(name) }, key);
  assert.deepEqual([...data.keys()], ['goodlife-settings-owner', 'goodlife-tutor-draft-owner', 'sb-other-auth-token']);
  assert.throws(() => clearLocalAuth({ removeItem() { throw new Error('unexpected delete'); } }, ''), /로그인 저장 위치/);
  assert.throws(() => clearLocalAuth({ removeItem() { throw new Error('blocked storage'); } }, key), /blocked storage/);
});

test('diagnostics show timeout then late recovery without serializing a session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), events = [];
  const stop = observeAuthSession(f.auth, { onSession() {}, onError() {}, diagnose: (step, details) => events.push({ step, ...details }) });
  t.mock.timers.tick(AUTH_RESTORE_TIMEOUT_MS);
  f.emit('TOKEN_REFRESHED', { access_token: 'SECRET', user: { id: 'SECRET' } });
  assert.deepEqual(events.map(e => e.step), ['restore_started', 'restore_timeout', 'auth_event', 'session_ready']);
  assert.equal(JSON.stringify(events).includes('SECRET'), false);
  stop();
});

test('diagnostic failure does not prevent timeout or sign-in', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(), sessions = [], errors = [];
  const stop = observeAuthSession(f.auth, { onSession: session => sessions.push(session), onError: code => errors.push(code), diagnose() { throw new Error('storage blocked'); } });
  t.mock.timers.tick(AUTH_RESTORE_TIMEOUT_MS);
  f.resolve({ data: { session: null } }); await settle();
  assert.deepEqual(errors, ['AUTH_RESTORE_TIMEOUT']); assert.deepEqual(sessions, [null]); stop();
});
