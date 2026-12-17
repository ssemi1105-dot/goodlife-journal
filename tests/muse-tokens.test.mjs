import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { authenticateToken, issueToken, listTokens, revokeToken } from '../server/muse/tokens.mjs';

const A = randomUUID(), B = randomUUID();
const invalid = { code: 'invalid_input' };
const unauthorized = { code: 'unauthorized' };
const read = { name: 'Muse', scopes: ['read'] };
const sha = text => createHash('sha256').update(text).digest('hex');

// Use the real query builder. The fake PostgREST endpoint intentionally
// returns full rows so accidental exposure through object spreads is visible.
function fixture() {
  const trace = [], rows = [];
  let hook;
  const fetch = async (input, options) => {
    const url = new URL(input);
    if (url.href.split('?')[0] !== 'https://fixture.invalid/rest/v1/api_tokens') throw new Error('Unexpected endpoint');
    const params = Object.fromEntries(url.searchParams);
    const { method } = options;
    const body = options.body ? JSON.parse(options.body) : null;
    trace.push({ method, params, body });
    const override = hook?.(trace.at(-1));
    if (override) return override;
    if (method === 'POST') {
      const row = { id: randomUUID(), created_at: new Date().toISOString(), revoked_at: null, last_used_at: null, ...body };
      rows.unshift(row);
      return Response.json([row], { status: 201 });
    }
    const filtered = rows.filter(row =>
      ['id', 'user_id', 'token_hash'].every(k => !params[k] || params[k] === 'eq.' + row[k])
      && (!params.revoked_at || (params.revoked_at === 'is.null' && row.revoked_at === null))
      && (!params.expires_at || (params.expires_at.startsWith('gt.') && Date.parse(row.expires_at) > Date.parse(params.expires_at.slice(3)))));
    if (method === 'PATCH') {
      for (const row of filtered) Object.assign(row, body);
      return Response.json(filtered);
    }
    if (method !== 'GET') throw new Error('Unexpected method');
    const start = Number(params.offset || 0);
    const page = filtered.slice(start, start + Number(params.limit || 100));
    return Response.json(page, { headers: { 'Content-Range': start + '-' + (start + page.length - 1) + '/' + filtered.length } });
  };
  const client = createClient('https://fixture.invalid', 'test-only', {
    global: { fetch }, auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return { client, trace, rows, intercept(fn) { hook = fn; } };
}

test('each issued PAT has 32 random bytes, a short prefix and a digest; the original never returns again', async () => {
  const { client, trace, rows } = fixture();
  const created = await issueToken(client, A, { ...read, name: '  뮤즈  ', expires_at: '2099-12-31T23:59:59+09:00' });
  const second = await issueToken(client, A, read);
  assert.equal(created.name, '뮤즈');
  assert.match(created.token, /^gl_pat_[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(created.token.slice(7), 'base64url').length, 32);
  assert.notEqual(created.token, second.token);
  assert.equal(created.token_prefix, created.token.slice(0, 15));
  assert.equal(created.expires_at, '2099-12-31T14:59:59.000Z');
  assert.equal(second.expires_at, null);
  assert.equal(rows[1].token_hash, sha(created.token));
  assert.equal(rows[0].token_hash, sha(second.token));
  assert.equal('token_hash' in created, false);
  const principal = await authenticateToken(client, created.token, 'read');
  assert.deepEqual(principal, { user_id: A, scopes: ['read'], expires_at: created.expires_at });
  const touch = trace.at(-1);
  assert.equal(touch.params.user_id, 'eq.' + A);
  assert.equal(touch.params.id, 'eq.' + created.id);
  assert.equal(touch.params.token_hash, 'eq.' + sha(created.token));
  assert.equal(touch.params.revoked_at, 'is.null');
  assert.equal(touch.params.expires_at, 'gt.' + touch.body.last_used_at);
  const list = await listTokens(client, A);
  assert.ok(list[1].last_used_at);
  const revoked = await revokeToken(client, A, { id: created.id, revoked: true });
  assert.ok(revoked.revoked_at);
  for (const output of [...list, revoked]) {
    assert.deepEqual(Object.keys(output).sort(), [
      'created_at', 'expires_at', 'id', 'last_used_at', 'name', 'revoked_at', 'scopes', 'token_prefix',
    ]);
  }
  for (const raw of [created.token, second.token]) {
    assert.equal(JSON.stringify({ rows, trace, list, revoked }).includes(raw), false);
    assert.equal(JSON.stringify({ principal, list, revoked }).includes(sha(raw)), false);
  }
  assert.ok(trace.every(({ params }) => params.select && !params.select.includes('token_hash') && params.select !== '*'));
});

test('a second owner cannot list or revoke a foreign grant, including when there are multiple pages', async () => {
  const { client, trace, rows } = fixture();
  const mine = await issueToken(client, A, read);
  const theirs = await issueToken(client, B, { ...read, scopes: ['write'] });
  for (let i = 0; i < 100; i++) rows.push({ ...rows[0], id: randomUUID(), token_hash: sha(String(i)) });
  assert.deepEqual((await listTokens(client, A)).map(x => x.id), [mine.id]);
  assert.equal((await listTokens(client, B)).length, 101);
  assert.equal(trace.at(-1).params.offset, '100');
  await assert.rejects(revokeToken(client, A, { id: theirs.id, revoked: true }), { code: 'not_found' });
  assert.equal(trace.at(-1).params.user_id, 'eq.' + A);
  await revokeToken(client, A, { id: mine.id, revoked: true });
  await assert.rejects(authenticateToken(client, mine.token, null), unauthorized);
  assert.equal((await authenticateToken(client, theirs.token, null)).user_id, B);
  assert.equal(rows[0].revoked_at, null);
});

test('malformed, unknown, revoked and expired credentials are 401, independent scope denials are 403', async () => {
  const { client, trace, rows } = fixture();
  for (const raw of [undefined, null, {}, 'Bearer abc', 'gl_pat_123', 'gl_pat_' + 'x'.repeat(44)]) {
    await assert.rejects(authenticateToken(client, raw, null), unauthorized);
  }
  assert.equal(trace.length, 0);
  for (const scopes of [['write'], ['read'], ['write', 'read']]) {
    const { token } = await issueToken(client, A, { ...read, scopes });
    const fake = token.slice(0, 22) + (token[22] === 'A' ? 'B' : 'A') + token.slice(23);
    await assert.rejects(authenticateToken(client, fake, null), unauthorized);
    await assert.rejects(authenticateToken(client, token, 'delete'), { code: 'forbidden' });
    assert.equal(rows[0].last_used_at, null);
    for (const scope of ['read', 'write']) {
      if (scopes.includes(scope)) assert.equal((await authenticateToken(client, token, scope)).user_id, A);
      else await assert.rejects(authenticateToken(client, token, scope), { code: 'forbidden' });
    }
    for (const expiry of ['2000-01-01T00:00:00Z', 'invalid', undefined]) {
      rows[0].expires_at = expiry;
      await assert.rejects(authenticateToken(client, token, null), unauthorized);
    }
  }
});

test('a revocation or expiration between lookup and last use prevents authorization', async () => {
  for (const column of ['revoked_at', 'expires_at']) {
    const { client, rows, intercept } = fixture();
    const { token } = await issueToken(client, A, { ...read, expires_at: '2099-01-01T00:00:00Z' });
    intercept(({ method }) => { if (method === 'PATCH') rows[0][column] = '2000-01-01T00:00:00Z'; });
    await assert.rejects(authenticateToken(client, token, 'read'), unauthorized);
    assert.equal(rows[0].last_used_at, null);
  }
});

test('owner, custom hash, undelete, invalid dates, scopes and unexpected keys never reach storage', async () => {
  const { client, trace } = fixture();
  for (const body of [
    null, [], {}, { ...read, user_id: B }, { ...read, token_hash: 'x' }, { ...read, name: ' ' },
    { ...read, name: 'a'.repeat(61) }, { ...read, name: 'a\nb' },
    ...[null, [], 'read', ['read', 'read'], ['admin'], ['read', 'write', 'delete']].map(scopes => ({ ...read, scopes })),
    ...['', 0, false, '2099-01-01', '2099-02-29T12:00:00Z', '2000-01-01T00:00:00Z',
      '2099-01-01T00:00:00', '2099-01-01T24:00:00Z'].map(expires_at => ({ ...read, expires_at })),
  ]) await assert.rejects(issueToken(client, A, body), invalid);
  for (const body of [null, {}, { id: A, revoked: false }, { id: A, revoked: true, user_id: B }, { id: 'bad', revoked: true }]) {
    await assert.rejects(revokeToken(client, A, body), invalid);
  }
  await assert.rejects(listTokens(client, ''), unauthorized);
  assert.equal(trace.length, 0);
});

test('unexpected database owner or error payload never becomes a token or a public error', async () => {
  const { client, rows, intercept } = fixture();
  const { token } = await issueToken(client, A, read);
  intercept(() => Response.json([{ ...rows[0], user_id: B }]));
  await assert.rejects(listTokens(client, A), { code: 'database_error' });
  intercept(({ method }) => method === 'PATCH' ? Response.json([{ ...rows[0], user_id: B }]) : null);
  await assert.rejects(authenticateToken(client, token, null), unauthorized);
  intercept(() => Response.json({ message: 'test-only-private-key', details: sha(token) }, { status: 400 }));
  await assert.rejects(authenticateToken(client, token, null), { code: 'database_error', message: 'database_error' });
  const broken = { from() { throw new Error('test-only-private-key'); } };
  await assert.rejects(issueToken(broken, A, read), { code: 'database_error', message: 'database_error' });
});
