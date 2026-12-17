import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { A, B } from './helpers/googleCalendarFixture.mjs';
import { googleEvent, personal, setupUnlinked } from './helpers/syncFixture.mjs';

// Use independent app sessions, PKCE verifiers, Google subjects and calendars.
// All OAuth and Calendar network calls terminate in the in-memory fixture.
const alice = 'alice-google', bob = 'bob-google';
const status = { action:'status' }, unlink = { action:'disconnect' }, pause = { action:'pause' };
const activation = ({ connectedAt }) => ({ enable:true, connectedAt });
const titles = items => [...items.values()].map(e => e.summary).sort();

async function begin(call, owner, subject) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const { authorizationUrl } = await call({ action:'start', challenge }, owner);
  const params = new URL(authorizationUrl).searchParams;
  assert.equal(params.get('code_challenge'), challenge);
  return { action:'complete', state:params.get('state'), verifier, code:subject };
}

async function authorize(call, owner, subject) {
  const finish = await begin(call, owner, subject);
  assert.deepEqual(await call(finish, owner), { connected:true });
  const current = await call(status, owner);
  assert.equal(current.email, subject + '@example.invalid');
  assert.ok(current.connectedAt);
  return current;
}

async function pair(...rows) {
  const fixture = setupUnlinked(...rows);
  const { call } = fixture;
  const [a, b] = await Promise.all([authorize(call, A, alice), authorize(call, B, bob)]);
  await Promise.all([call(activation(a), A), call(activation(b), B)]);
  return fixture;
}

test('interleaved consent and sync keep two owners separate even for equal event IDs and dates', async () => {
  const { call, records, events, links, calls } = setupUnlinked(personal('A-local'), personal('B-local', B));
  const [a, b] = await Promise.all([begin(call, A, alice), begin(call, B, bob)]);
  assert.deepEqual(await call(a, B, 400), { error:'expired' });
  await Promise.all([call(b, B), call(a, A)]);
  const [first, second] = await Promise.all([call(status,A), call(status,B)]);
  assert.equal(first.email, alice + '@example.invalid');
  assert.equal(second.email, bob + '@example.invalid');
  assert.equal(first.sync.enabled || second.sync.enabled, false);
  assert.equal(calls.length, 0);
  await Promise.all([call(activation(first), A), call(activation(second), B)]);
  assert.deepEqual(titles(events(A)), ['A-local']);
  assert.deepEqual(titles(events(B)), ['B-local']);
  const sameId = 'duplicateid';
  events(A).set(sameId, googleEvent('A-Google', { id:sameId }));
  events(B).set(sameId, googleEvent('B-Google', { id:sameId }));
  await Promise.all([call({ user_id:B }, A), call({ user_id:A }, B)]);
  assert.equal(links.length, 4);
  assert.equal(records.length, 4);
  for (const [owner, prefix] of [[A, 'A'], [B, 'B']]) {
    const imported = links.find(l => l.google_id === sameId && l.user_id === owner);
    const row = records.find(r => r.id === imported.record_id);
    assert.equal(row.user_id, owner);
    assert.equal(row.title, prefix + '-Google');
  }
  const record = records.find(r => r.title === 'A-Google');
  record.title = record.data.title = 'A-edit';
  Object.assign(events(A).get(sameId), { summary:'A-other-edit', etag:'"2"' });
  const { conflicts } = await call({}, A);
  assert.equal(conflicts.length, 1);
  assert.doesNotMatch(JSON.stringify(conflicts), /B-local|B-Google/);
  const resolve = { id: conflicts[0].id, choice:'google' };
  assert.deepEqual(await call({ resolve }, B, 409), { error:'stale_conflict' });
  assert.equal(record.title, 'A-edit');
  await call({ resolve }, A);
  assert.equal(record.title, 'A-other-edit');
  assert.deepEqual(titles(events(B)), ['B-Google','B-local']);
});

test('revoked access stops only its owner; reconsent checks identity and recovers the same calendar', async () => {
  const { call, connections, events, targets, calendars, records, calls, withdraw, advance } =
    await pair(personal('A-local'), personal('B-local', B));
  const previous = await call(status, A);
  const cipher = connections.find(c => c.user_id === A).refresh_ciphertext;
  const target = targets.find(t => t.user_id === A);
  const remote = googleEvent('A-after-recovery');
  events(A).set(remote.id, remote);
  records.push(personal('B-new', B));
  withdraw(alice);
  advance(300000);
  const before = calls.length;
  const [denied, continued] = await Promise.all([call({}, A, 400), call({}, B)]);
  assert.deepEqual(denied, { error:'invalid_grant' });
  assert.ok(continued.enabled);
  assert.ok(calls.slice(before).every(req => req.sub === bob));
  assert.deepEqual(titles(events(B)), ['B-local', 'B-new']);
  assert.equal(records.length, 3);
  assert.equal((await call(status, A)).sync.lastSyncedAt, previous.sync.lastSyncedAt);
  const wrong = await begin(call, A, bob);
  assert.deepEqual(await call(wrong, A, 409), { error:'account_mismatch' });
  assert.equal(connections.find(c => c.user_id === A).refresh_ciphertext, cipher);
  const renewed = await authorize(call, A, alice);
  assert.notEqual(renewed.connectedAt, previous.connectedAt);
  assert.notEqual(connections.find(c => c.user_id === A).refresh_ciphertext, cipher);
  assert.deepEqual(await call(activation(previous), A, 409), { error:'connection_changed' });
  assert.equal((await call({ connectedAt:renewed.connectedAt }, A)).changed, true);
  assert.equal(records.filter(r => r.user_id === A && r.title === remote.summary).length, 1);
  assert.equal(targets.find(t => t.user_id === A), target);
  assert.equal(calendars.size, 2);
  await call({}, B);
});

test('offline revocation clears the local grant, rejects duplicate binding and leaves the other sync in flight', async () => {
  const { call, controls, events, calendars, connections, revocations, advance } =
    await pair(personal('A-local'), personal('B-local', B));
  const held = Promise.withResolvers(), resume = Promise.withResolvers();
  controls.wait = async subject => {
    if (subject === bob) { held.resolve(); await resume.promise; }
  };
  const other = call({}, B);
  await held.promise;
  try {
    controls.failRevoke = true;
    assert.deepEqual(await call(unlink, A), { revoked:false });
    assert.deepEqual(revocations, [alice]);
    assert.deepEqual(await call(status, A), { configured:true, connected:false });
    assert.deepEqual(connections.map(row => row.user_id), [B]);
    assert.deepEqual(await call(await begin(call, A, bob), A, 409), { error:'conflict' });
    assert.deepEqual(revocations, [alice]);
    assert.equal(connections.length, 1);
  } finally {
    resume.resolve();
    assert.equal((await other).enabled, true);
  }
  advance(1000);
  controls.failRevoke = false;
  controls.wait = null;
  const restored = await authorize(call, A, alice);
  assert.equal(restored.sync.enabled, false);
  await call(activation(restored), A);
  assert.equal(calendars.size, 2);
  assert.deepEqual(titles(events(A)), ['A-local']);
  assert.deepEqual(await call(unlink, A), { revoked:true });
  assert.deepEqual(revocations, [alice, alice]);
  assert.equal((await call({}, B)).enabled, true);
  assert.deepEqual(titles(events(B)), ['B-local']);
});

test('an interrupted disconnect stays disabled after lease expiry even while the grant is valid', async () => {
  const { call, controls, refreshes, records, events, advance } = await pair();
  const previous = await call(status, A);
  controls.failRevoke = controls.blockDisconnect = true;
  assert.deepEqual(await call(unlink, A, 503), { error:'database_error' });
  controls.failRevoke = controls.blockDisconnect = false;
  records.push(personal('do not export'));
  const before = refreshes.length;
  assert.equal((await call(status, A)).sync.enabled, false);
  assert.deepEqual(await call({}, A, 409), { error:'busy' });
  advance(91000);
  assert.deepEqual(await call({}, A, 409), { error:'sync_disabled' });
  assert.deepEqual(await call(activation(previous), A, 409), { error:'sync_disabled' });
  assert.equal(refreshes.length, before);
  assert.equal(events(A).size, 0);
  assert.deepEqual(await call(unlink, A), { revoked:true });
  assert.equal((await call({}, B)).enabled, true);
});

test('a reused Google account keeps separate calendars for each Goodlife owner', async () => {
  const { call, events, records, targets, calendars, advance } =
    setupUnlinked(personal('A-journal'), personal('B-journal', B));
  const connect = async owner => call(activation(await authorize(call, owner, alice)), owner);
  await connect(A);
  const first = events(A);
  const inbound = googleEvent('A-Google');
  first.set(inbound.id, inbound);
  await call({}, A);
  await call(unlink, A);
  advance(1000);
  await connect(B);
  assert.notEqual(targets[0].account_hash, targets[1].account_hash);
  assert.deepEqual(titles(events(B)), ['B-journal']);
  assert.deepEqual(records.filter(r => r.user_id === B).map(r => r.title), ['B-journal']);
  assert.deepEqual(titles(first), ['A-Google', 'A-journal']);
  await call(unlink, B);
  advance(1000);
  await connect(A);
  assert.equal(events(A), first);
  assert.equal(calendars.size, 2);
  assert.equal(records.length, 3);
});

test('lost responses, pause, restart and reconnect reconcile pending writes exactly once', async () => {
  const { call, controls, records, events, links, advance, refreshes } = await pair();
  records.push(personal('A-outbound'));
  controls.loseResponse = true;
  assert.deepEqual(await call({}, A, 502), { error:'google_error' });
  assert.equal(links[0].state, 'sending');
  assert.equal((await call(pause, A)).enabled, false);
  const boundary = refreshes.length;
  const inbound = googleEvent('A-inbound');
  events(A).set(inbound.id, inbound);
  assert.deepEqual(await call({}, A, 409), { error:'sync_disabled' });
  await call({}, B);
  assert.deepEqual(refreshes.slice(boundary), [bob]);
  assert.equal(records.length, 1);
  controls.loseLocalResponse = true;
  assert.deepEqual(await call(activation(await call(status,A)), A, 503), { error:'database_error' });
  assert.equal(links.find(link => link.google_id === inbound.id).state, 'live');
  assert.equal(records.length, 2);
  await call(unlink, A);
  advance(1000);
  const newConsent = await authorize(call, A, alice);
  await call(activation(newConsent), A);
  await call({}, A);
  assert.equal(records.length, 2);
  assert.ok(records.every(row => row.user_id === A));
  assert.deepEqual(titles(events(A)), ['A-inbound', 'A-outbound']);
  assert.equal(links.length, 2);
  assert.ok(links.every(link => link.state === 'live' && link.user_id === A));
  assert.equal(events(B).size, 0);
});

test('a local purge following an unacknowledged import cannot be undone by a retry', async () => {
  const { call, controls, records, events, links } = await pair(personal('B-local', B));
  const inbound = googleEvent('A-imported');
  events(A).set(inbound.id, inbound);
  controls.loseLocalResponse = true;
  assert.deepEqual(await call({}, A, 503), { error:'database_error' });
  const ownerLink = links.find(l => l.user_id === A);
  assert.equal(ownerLink.state, 'live');
  const index = records.findIndex(row => row.user_id === A && row.id === ownerLink.record_id);
  assert.ok(index >= 0);
  records.splice(index, 1); // Trash + permanent purge before the next pass.
  await call({}, A);
  await call({}, A);
  assert.equal(ownerLink.state, 'deleted');
  assert.equal(ownerLink.base_hash, null);
  assert.equal(events(A).get(inbound.id).status, 'cancelled');
  assert.deepEqual(records.map(row => row.user_id), [B]);
  assert.deepEqual(titles(events(B)), ['B-local']);
});

test('a user restoration after an unacknowledged trash commit survives retries with its memo intact', async () => {
  const row = personal('A-keep');
  const { call, controls, events, links, advance } = await pair(row);
  const link = links[0];
  const deletedId = link.google_id;
  events(A).set(deletedId, { id:deletedId, status:'cancelled' });
  controls.loseLocalResponse = true;
  assert.deepEqual(await call({}, A, 503), { error:'database_error' });
  assert.equal(row.category_id, '__trash');
  assert.equal(link.state, 'deleted');
  advance(1000);
  Object.assign(row, row.data.record, { updated_at:'2026-12-17T10:00:01.000Z' });
  await call({}, A);
  await call({}, A);
  assert.equal(link.state, 'live');
  assert.notEqual(link.google_id, deletedId);
  assert.equal(events(A).get(link.google_id).summary, 'A-keep');
  assert.equal(events(A).size, 2);
  assert.equal(events(A).get(deletedId).status, 'cancelled');
  assert.equal(row.category_id, '__calendar_event');
  assert.equal(row.data.memo, 'private-memo');
});

test('replacement rejects stale and unstamped requests before any token use or writes', async () => {
  const { call, calls, writes, refreshes, advance, records, calendars, events } = await pair(personal('A-local'));
  const { connectedAt } = await call(status, A);
  await call(unlink, A);
  advance(5000);
  const replacement = await authorize(call, A, 'other-google');
  assert.notEqual(replacement.connectedAt, connectedAt);
  assert.equal(replacement.sync.enabled, false);
  await call(activation(replacement), A);
  const oldCalendar = [...calendars.values()].find(c => c.sub === alice);
  const newCalendar = [...calendars.values()].find(c => c.sub === 'other-google');
  assert.ok(oldCalendar && newCalendar);
  assert.equal(events(A), newCalendar.items);
  records.push(personal('new edit'));
  const before = [calls.length, writes.length, refreshes.length];
  for (const body of [
    { connectedAt }, { connectedAt, enable:true }, { ...pause, connectedAt }, { ...unlink, connectedAt },
    { connectedAt:undefined }, { ...pause, connectedAt:undefined }, { ...unlink, connectedAt:undefined },
  ]) assert.deepEqual(await call(body, A, 409), { error:'connection_changed' });
  assert.deepEqual([calls.length, writes.length, refreshes.length], before);
  await call({connectedAt:replacement.connectedAt}, A);
  assert.deepEqual(titles(newCalendar.items), ['A-local', 'new edit']);
  assert.deepEqual(titles(oldCalendar.items), ['A-local']);
});
