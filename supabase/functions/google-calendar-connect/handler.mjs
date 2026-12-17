import { authorizationUrl, decryptRefresh, encryptRefresh, exchangeGoogle, revokeGoogle } from './google.mjs';

const TABLE = 'google_calendar_connections';
const CALLBACK = '/google-calendar-callback.html';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CLEAR = { pending_phase: null, pending_state_hash: null, pending_challenge: null, pending_expires_at: null };
const errors = {
  unauthorized: 401, config_error: 503, database_error: 503, invalid_request: 400, invalid_grant: 400,
  expired: 400, busy: 409, conflict: 409, account_mismatch: 409, missing_scope: 403,
  missing_refresh_token: 400, identity_failed: 400, google_error: 502, crypto_error: 503,
};
const fail = code => { throw Object.assign(new Error(code), { code }); };
const digest = async value => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const stateHash = async state => Array.from(await digest(state), n => n.toString(16).padStart(2, '0')).join('');

function appOrigin(value) {
  try {
    const url = new URL(value);
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol === 'https:' || local) && (value === url.origin || value === url.origin + '/')) return url.origin;
  } catch { /* An absent or malformed secret must not open CORS. */ }
  return null;
}

function configured(config) {
  try {
    const key = atob(config.encryptionKey);
    return Boolean(config.clientId && config.clientSecret && key.length === 32 && btoa(key) === config.encryptionKey);
  } catch { return false; }
}

// Only the validated Supabase user id reaches this repository. A revision
// guards every mutation, including the claim before a remote side effect.
function repository(client, userId) {
  async function run(query, required = false, linking = false) {
    const { data, error } = await query.maybeSingle();
    if (error?.code === '23505') fail(linking ? 'conflict' : 'busy');
    if (['42P01', 'PGRST205'].includes(error?.code)) fail('config_error');
    if (error) fail('database_error');
    if (required && !data) fail('busy');
    if (data && data.user_id !== userId) fail('database_error');
    return data;
  }
  const byOwner = query => query.eq('user_id', userId);
  return {
    read: status => run(byOwner(client.from(TABLE).select(status ? 'user_id,email' : '*'))),
    write(previous, changes) {
      const patch = { ...changes, revision: crypto.randomUUID(), updated_at: new Date().toISOString() };
      const query = previous
        ? byOwner(client.from(TABLE).update(patch)).eq('revision', previous.revision)
        : client.from(TABLE).insert({ ...patch, user_id: userId });
      return run(query.select('*'), true, Boolean(changes.google_subject));
    },
    remove: row => run(byOwner(client.from(TABLE).delete()).eq('revision', row.revision).select('user_id'), true),
  };
}

async function execute({ config, db, userId, body, googleFetch, now }) {
  const { action } = body;
  if (!['status', 'start', 'complete', 'disconnect'].includes(action)) fail('invalid_request');
  const row = await db.read(action === 'status');
  if (action === 'status') {
    return { configured: configured(config), connected: Boolean(row?.email), ...(row?.email ? { email: row.email } : {}) };
  }
  const current = now();
  const expires = seconds => new Date(current + seconds * 1000).toISOString();
  const pending = Date.parse(row?.pending_expires_at) > current;
  if (pending && ['exchanging', 'disconnecting'].includes(row?.pending_phase)) fail('busy');

  if (action === 'disconnect') {
    if (!row?.google_subject) {
      if (row) await db.remove(row);
      return { revoked: true };
    }
    const claim = await db.write(row, { ...CLEAR, pending_phase: 'disconnecting', pending_expires_at: expires(90) });
    let revoked = false;
    try {
      const refresh = await decryptRefresh(config, userId, row.google_subject, row.refresh_ciphertext);
      await revokeGoogle(refresh, googleFetch);
      revoked = true;
    } catch { /* Delete locally even if Google is offline. The UI links to manual revocation. */ }
    await db.remove(claim);
    return { revoked };
  }
  if (!configured(config)) fail('config_error');
  if (action === 'start') {
    if (typeof body.challenge !== 'string' || !TOKEN.test(body.challenge)) fail('invalid_request');
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const url = authorizationUrl(config, state, body.challenge);
    await db.write(row, {
      pending_state_hash: await stateHash(state), pending_challenge: body.challenge,
      pending_phase: 'pending', pending_expires_at: expires(600),
    });
    return { authorizationUrl: url };
  }

  const { code, verifier, state } = body;
  if (typeof code !== 'string' || !code.trim() || code.length > 4096
    || typeof state !== 'string' || !TOKEN.test(state)
    || typeof verifier !== 'string' || !TOKEN.test(verifier)) fail('invalid_request');
  if (!pending || row?.pending_phase !== 'pending' || row.pending_state_hash !== await stateHash(state)
    || row.pending_challenge !== base64url(await digest(verifier))) fail('expired');

  // A second callback cannot exchange this code. A failed reauthorization
  // must leave the existing link and calendar intact.
  const claim = await db.write(row, { pending_phase: 'exchanging', pending_expires_at: expires(90) });
  try {
    const { subject, email, refreshToken, scopes } = await exchangeGoogle(config, code, verifier, googleFetch);
    if (row.google_subject && row.google_subject !== subject) fail('account_mismatch');
    await db.write(claim, {
      ...CLEAR, google_subject: subject, email, scopes,
      refresh_ciphertext: await encryptRefresh(config, userId, subject, refreshToken),
      connected_at: new Date(now()).toISOString(),
    });
    return { connected: true };
  } catch (error) {
    // Never revoke a newly received grant on a duplicate account: Google
    // revocation could also invalidate the other owner's existing connection.
    try {
      if (row.google_subject) await db.write(claim, CLEAR);
      else await db.remove(claim);
    } catch { /* A newer revision wins. Stale claims expire automatically. */ }
    throw error;
  }
}

async function readBody(req) {
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json'
    || Number(req.headers.get('content-length')) > 8192 || !req.body) fail('invalid_request');
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let length = 0, raw = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 8192) { await reader.cancel(); fail('invalid_request'); }
      raw += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(raw + decoder.decode());
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Reject malformed bodies without echoing them. */ }
  fail('invalid_request');
}

export function createCalendarHandler({ createClient, env, googleFetch = fetch, now = Date.now }) {
  return async req => {
    const origin = appOrigin(env('GOOGLE_CALENDAR_APP_ORIGIN'));
    const headers = { 'Cache-Control': 'no-store', 'Vary': 'Origin' };
    const respond = (data, status = 200) => Response.json(data, { status, headers });
    if (!origin || req.headers.get('origin') !== origin) return respond({ error: 'origin_denied' }, 403);
    headers['Access-Control-Allow-Origin'] = origin;
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...headers,
        'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
        'Access-Control-Allow-Methods': 'POST, OPTIONS' } });
    }
    if (req.method !== 'POST') return respond({ error: 'invalid_request' }, 405);
    try {
      const url = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY');
      if (!url || !key) fail('config_error');
      const token = /^Bearer ([^\s]+)$/i.exec(req.headers.get('authorization') || '')?.[1];
      if (!token) fail('unauthorized');
      const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      const { data, error } = await client.auth.getUser(token);
      if (error || !data?.user?.id || data.user.is_anonymous) fail('unauthorized');
      const userId = data.user.id;
      const config = {
        clientId: env('GOOGLE_CALENDAR_CLIENT_ID')?.trim(), clientSecret: env('GOOGLE_CALENDAR_CLIENT_SECRET')?.trim(),
        encryptionKey: env('GOOGLE_CALENDAR_ENCRYPTION_KEY')?.trim(), redirectUri: origin + CALLBACK,
      };
      const body = await readBody(req);
      return respond(await execute({ config, db: repository(client, userId), userId, body, googleFetch, now }));
    } catch (error) {
      const code = Object.hasOwn(errors, error?.code) ? error.code : 'database_error';
      return respond({ error: code }, errors[code]);
    }
  };
}
