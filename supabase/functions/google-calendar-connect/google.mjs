// Pin the issuer's endpoints. Neither the browser nor the token response may
// choose a destination for a secret, even through an HTTP redirect.
const AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const CALENDAR = 'https://www.googleapis.com/auth/calendar.app.created';
const EMAIL = 'https://www.googleapis.com/auth/userinfo.email';
const encoder = new TextEncoder();
const fail = code => { throw Object.assign(new Error(code), { code }); };
const string = value => typeof value === 'string' && value.trim().length > 0;

function checkClient(config) {
  if (!string(config?.clientId) || !string(config.redirectUri)) fail('config_error');
  let uri;
  try { uri = new URL(config.redirectUri); } catch { fail('config_error'); }
  const local = uri.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname);
  if ((!local && uri.protocol !== 'https:') || uri.username || uri.password || uri.hash) fail('config_error');
}

export function authorizationUrl(config, state, challenge) {
  checkClient(config);
  if (!string(state) || !string(challenge) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) fail('invalid_grant');
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: 'openid email ' + CALENDAR,
    include_granted_scopes: 'false',
    access_type: 'offline',
    prompt: 'consent select_account',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

function post(fields) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  };
}

async function request(fetchImpl, url, init) {
  // Do not forward Google error descriptions, response bodies or transport
  // exceptions to logs or to the app. They can contain sensitive values.
  try {
    const response = await fetchImpl(url, {
      ...init, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000),
    });
    if (url === REVOKE && response.status === 200) return;
    const data = await response.json();
    return { status: response.status, data };
  } catch {
    fail('google_error');
  }
}

function checkToken({ status, data }, previousScopes) {
  if (status === 429) fail('rate_limited');
  if (status !== 200 || data?.error) {
    if (data?.error === 'invalid_grant') fail('invalid_grant');
    if (data?.error === 'invalid_client') fail('config_error');
    fail('google_error');
  }
  if (!string(data?.access_token) || (data.token_type && !/^Bearer$/i.test(data.token_type))) fail('google_error');
  // An omitted scope on renewal inherits the original grant (RFC 6749 §5.1).
  const scopes = data.scope === undefined && Array.isArray(previousScopes)
    ? previousScopes : string(data.scope) ? [...new Set(data.scope.trim().split(/\s+/))] : [];
  if (!scopes.includes(CALENDAR) || !scopes.includes('openid')
    || !(scopes.includes('email') || scopes.includes(EMAIL))) fail('missing_scope');
  return scopes;
}

async function identity(accessToken, fetchImpl) {
  // Resolve identity with the access token received directly from Google.
  // Never identify a user by their (changeable) email or an unverified JWT.
  const profile = await request(fetchImpl, USERINFO, {
    method: 'GET', headers: { Authorization: 'Bearer ' + accessToken },
  });
  if (profile.status === 429) fail('rate_limited');
  const { sub, email, email_verified } = profile.data || {};
  if (profile.status !== 200 || !string(sub) || !/^[\x21-\x7e]{1,255}$/.test(sub)
    || !string(email) || email.length > 320 || !/^[^@\s]+@[^@\s]+$/.test(email)
    || !(email_verified === true || email_verified === 'true')) fail('identity_failed');
  return { subject: sub, email };
}

export async function exchangeGoogle(config, code, verifier, fetchImpl = fetch) {
  checkClient(config);
  if (!string(config.clientSecret)) fail('config_error');
  if (!string(code) || !string(verifier) || !/^[a-zA-Z0-9._~-]{43,128}$/.test(verifier)) fail('invalid_grant');
  const result = await request(fetchImpl, TOKEN, post({
    grant_type: 'authorization_code',
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    code,
    code_verifier: verifier,
  }));
  const scopes = checkToken(result);
  const { access_token, refresh_token } = result.data;
  if (!string(refresh_token)) fail('missing_refresh_token');
  return { ...await identity(access_token, fetchImpl), refreshToken: refresh_token, scopes };
}

// Called only by the server's Calendar transport. Never return the short-lived
// credential to the browser or store it alongside the encrypted refresh token.
export async function refreshGoogle(config, userId, row, fetchImpl = fetch) {
  if (!string(config?.clientId) || !string(config.clientSecret)) fail('config_error');
  if (!row?.google_subject || row.user_id !== userId) fail('account_mismatch');
  const refresh = await decryptRefresh(config, userId, row.google_subject, row.refresh_ciphertext);
  const result = await request(fetchImpl, TOKEN, post({
    grant_type: 'refresh_token', client_id: config.clientId, client_secret: config.clientSecret,
    refresh_token: refresh,
  }));
  checkToken(result, row.scopes);
  const access = result.data.access_token;
  if ((await identity(access, fetchImpl)).subject !== row.google_subject) fail('account_mismatch');
  return access;
}

export async function revokeGoogle(refreshToken, fetchImpl = fetch) {
  if (!string(refreshToken)) fail('missing_refresh_token');
  const result = await request(fetchImpl, REVOKE, post({ token: refreshToken }));
  if (!result || (result.status === 400 && result.data?.error === 'invalid_token')) return;
  fail('google_error');
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  const bytes = Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
  if (encode(bytes) !== value) fail('crypto_error');
  return bytes;
}

async function importKey(config, usage) {
  try {
    const base64 = config.encryptionKey.trim();
    const raw = atob(base64);
    if (raw.length !== 32 || btoa(raw) !== base64) fail('config_error');
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    return await crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, [usage]);
  } catch {
    fail('config_error');
  }
}

function algorithm(userId, subject, iv) {
  if (!string(userId) || !string(subject) || iv.length !== 12) fail('crypto_error');
  // Bind a ciphertext to one Goodlife owner and one immutable Google sub.
  const additionalData = encoder.encode(JSON.stringify(['goodlife.google-calendar.v1', userId, subject]));
  return { name: 'AES-GCM', iv, additionalData, tagLength: 128 };
}

export async function encryptRefresh(config, userId, subject, refreshToken) {
  const key = await importKey(config, 'encrypt');
  if (!string(refreshToken)) fail('missing_refresh_token');
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(algorithm(userId, subject, iv), key, encoder.encode(refreshToken));
    return ['v1', encode(iv), encode(new Uint8Array(sealed))].join('.');
  } catch {
    fail('crypto_error');
  }
}

export async function decryptRefresh(config, userId, subject, ciphertext) {
  const key = await importKey(config, 'decrypt');
  try {
    const parts = ciphertext.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') fail('crypto_error');
    const plain = await crypto.subtle.decrypt(algorithm(userId, subject, decode(parts[1])), key, decode(parts[2]));
    return new TextDecoder('utf-8', { fatal: true }).decode(plain);
  } catch {
    fail('crypto_error');
  }
}
