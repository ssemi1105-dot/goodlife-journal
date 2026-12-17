import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizationUrl, exchangeGoogle, revokeGoogle, encryptRefresh, decryptRefresh,
} from '../supabase/functions/google-calendar-connect/google.mjs';

const calendar = 'https://www.googleapis.com/auth/calendar.app.created';
const emailScope = 'https://www.googleapis.com/auth/userinfo.email';
const config = {
  clientId: 'fixture.apps.googleusercontent.com',
  clientSecret: 'test-only-secret+&=',
  redirectUri: 'https://goodlife.example/google-calendar-callback.html',
  encryptionKey: Buffer.alloc(32, 32).toString('base64'),
};
const verifier = 'z'.repeat(43);
const tokens = {
  access_token: 'test-access-token', refresh_token: 'test-refresh-token+&=', token_type: 'Bearer',
  scope: ['openid', emailScope, calendar].join(' '), id_token: 'not-an-identity-source',
};
const identity = { sub: '123456789012345678901', email: 'test@example.invalid', email_verified: true };
const error = code => ({ code, message: code });

function mockGoogle(...responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  };
  return { calls, fetchImpl };
}

test('authorization requests offline PKCE consent only for identity and app-created calendars', () => {
  const state = 'glcal.some-opaque-state';
  const challenge = 'x'.repeat(43);
  const url = new URL(authorizationUrl(config, state, challenge));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    client_id: config.clientId, redirect_uri: config.redirectUri, state,
    response_type: 'code', scope: 'openid email ' + calendar, include_granted_scopes: 'false',
    access_type: 'offline', prompt: 'consent select_account', code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  for (const redirectUri of ['not a URL', 'http://goodlife.example/app', 'https://goodlife.example/app#foo']) {
    assert.throws(() => authorizationUrl({ ...config, redirectUri }, state, challenge), error('config_error'));
  }
  assert.throws(() => authorizationUrl(config, '', challenge), error('invalid_grant'));
  assert.throws(() => authorizationUrl(config, state, 'plain'), error('invalid_grant'));
});

test('code exchange posts to Google, verifies identity with access token, returns no access or ID token', async () => {
  const code = '4/test+&=';
  const { calls, fetchImpl } = mockGoogle(Response.json(tokens), Response.json(identity));
  const result = await exchangeGoogle(config, code, verifier, fetchImpl);
  assert.equal(calls.length, 2);
  const [exchange, profile] = calls;
  for (const request of calls) {
    assert.equal(request.redirect, 'error');
    assert.equal(request.credentials, 'omit');
    assert.ok(request.signal instanceof AbortSignal);
  }
  assert.equal(exchange.url, 'https://oauth2.googleapis.com/token');
  assert.equal(exchange.method, 'POST');
  assert.equal(exchange.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(exchange.body)), {
    client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri,
    grant_type: 'authorization_code', code, code_verifier: verifier,
  });
  assert.equal(profile.method, 'GET');
  assert.equal(profile.url, 'https://openidconnect.googleapis.com/v1/userinfo');
  assert.deepEqual(profile.headers, { Authorization: 'Bearer ' + tokens.access_token });
  assert.equal(profile.body, undefined);
  assert.deepEqual(result, {
    subject: identity.sub, email: identity.email, refreshToken: tokens.refresh_token,
    scopes: ['openid', emailScope, calendar],
  });
});

test('short email scope and the full userinfo email URI are both recognized', async () => {
  const data = { ...tokens, scope: 'email openid  ' + calendar + ' email' };
  const { fetchImpl } = mockGoogle(Response.json(data), Response.json(identity));
  const result = await exchangeGoogle(config, 'code', verifier, fetchImpl);
  assert.deepEqual(result.scopes, ['email', 'openid', calendar]);
});

test('invalid verifier, denied scope, missing offline grant and malformed token stop the exchange', async () => {
  const blank = mockGoogle();
  await assert.rejects(exchangeGoogle(config, 'code', 'short', blank.fetchImpl), error('invalid_grant'));
  await assert.rejects(exchangeGoogle(config, '', verifier, blank.fetchImpl), error('invalid_grant'));
  assert.equal(blank.calls.length, 0);
  for (const [patch, expected] of [
    [{ scope:'openid email' }, 'missing_scope'],
    [{ scope:'openid email https://www.googleapis.com/auth/calendar' }, 'missing_scope'],
    [{ scope:'openid ' + calendar }, 'missing_scope'],
    [{ scope:'email ' + calendar }, 'missing_scope'],
    [{ scope:null }, 'missing_scope'],
    [{ refresh_token:'' }, 'missing_refresh_token'],
    [{ access_token:'' }, 'google_error'],
    [{ token_type:'unknown' }, 'google_error'],
  ]) {
    const { calls, fetchImpl } = mockGoogle(Response.json({ ...tokens, ...patch }));
    await assert.rejects(exchangeGoogle(config, 'code', verifier, fetchImpl), error(expected));
    assert.equal(calls.length, 1);
  }
});

test('userinfo requires a successful response, immutable subject, and verified email', async () => {
  for (const patch of [{ sub: '' }, { sub: 123 }, { email: '' }, { email_verified:false }, { email_verified:'false' }, { email_verified:null }]) {
    const { fetchImpl } = mockGoogle(Response.json(tokens), Response.json({ ...identity, ...patch }));
    await assert.rejects(exchangeGoogle(config, 'code', verifier, fetchImpl), error('identity_failed'));
  }
  const denied = mockGoogle(Response.json(tokens), Response.json(identity, { status: 401 }));
  await assert.rejects(exchangeGoogle(config, 'code', verifier, denied.fetchImpl), error('identity_failed'));
});

test('no raw provider or transport error text escapes the protocol boundary', async () => {
  const secret = tokens.refresh_token;
  for (const [response, expected] of [
    [new Error(secret), 'google_error'],
    [new Response(secret, { status: 500 }), 'google_error'],
    [Response.json({ error: 'invalid_grant', error_description: secret }, {status:400}), 'invalid_grant'],
    [Response.json({ error: 'invalid_client', error_description: secret }, {status:401}), 'config_error'],
    [Response.json({ error: secret }, {status:400}), 'google_error'],
  ]) {
    await assert.rejects(exchangeGoogle(config, 'code', verifier, mockGoogle(response).fetchImpl), err => {
      assert.equal(err.code, expected);
      assert.equal(err.message, expected);
      assert.equal(JSON.stringify(err).includes(secret), false);
      assert.equal(err.cause, undefined);
      return true;
    });
  }
});

test('revocation keeps token in POST body and recognizes already revoked tokens without masking failures', async () => {
  for (const response of [new Response(null, { status:200 }), Response.json({error:'invalid_token'}, {status:400})]) {
    const { calls, fetchImpl } = mockGoogle(response);
    await revokeGoogle(tokens.refresh_token, fetchImpl);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://oauth2.googleapis.com/revoke');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].redirect, 'error');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0].body)), {token: tokens.refresh_token});
  }
  for (const failure of [
    new Error(tokens.refresh_token), Response.json({error:'invalid_request'}, {status:400}),
    Response.json({error:'invalid_token'}, {status:503}),
  ]) {
    await assert.rejects(revokeGoogle(tokens.refresh_token, mockGoogle(failure).fetchImpl), error('google_error'));
  }
});

test('randomized, versioned AES-GCM ciphertext is bound to its Goodlife owner and Google identity', async () => {
  const seal = () => encryptRefresh(config, 'owner', identity.sub, tokens.refresh_token);
  const first = await seal();
  const second = await seal();
  assert.notEqual(first, second);
  assert.match(first, /^v1\.[a-zA-Z0-9_-]{16}\.[a-zA-Z0-9_-]+$/);
  assert.equal(first.includes(tokens.refresh_token), false);
  assert.equal(await decryptRefresh(config, 'owner', identity.sub, first), tokens.refresh_token);
  await assert.rejects(decryptRefresh(config, 'another-owner', identity.sub, first), error('crypto_error'));
  await assert.rejects(decryptRefresh(config, 'owner', 'another-sub', first), error('crypto_error'));
  const otherKey = { ...config, encryptionKey:Buffer.alloc(32, 45).toString('base64') };
  await assert.rejects(decryptRefresh(otherKey, 'owner', identity.sub, first), error('crypto_error'));
});

test('invalid key, tampered envelope, unknown version or empty token fail closed', async () => {
  for (const encryptionKey of ['not-a-key', Buffer.alloc(16).toString('base64'), '']) {
    await assert.rejects(encryptRefresh({ encryptionKey }, 'owner', 'sub', 'token'), error('config_error'));
  }
  await assert.rejects(encryptRefresh(config, 'owner', 'sub', ''), error('missing_refresh_token'));
  const value = await encryptRefresh(config, 'owner', 'sub', 'token');
  const [, iv, encrypted] = value.split('.');
  const alter = s => (s[0] === 'B' ? 'A' : 'B') + s.slice(1);
  for (const tampered of [
    'v2.' + iv + '.' + encrypted, 'v1.' + alter(iv) + '.' + encrypted, 'v1.' + iv + '.' + alter(encrypted),
    value + '.extra', 'v1.bad.!', '', 'token',
  ]) {
    await assert.rejects(decryptRefresh(config, 'owner', 'sub', tampered), error('crypto_error'));
  }
});
