import { createHash, randomBytes } from 'node:crypto';
import { validDate } from '../../src/utils/isoDate.js';

const TABLE = 'api_tokens';
const META = 'user_id,id,name,token_prefix,scopes,expires_at,revoked_at,last_used_at,created_at';
const AUTH = 'id,user_id,scopes,expires_at,revoked_at';
const PAGE_SIZE = 100;
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const PAT = /^gl_pat_[A-Za-z0-9_-]{43}$/;
const digest = value => createHash('sha256').update(value, 'utf8').digest('hex');
const fail = code => { throw Object.assign(new Error(code), { code }); };

function validateOwner(userId) {
  if (typeof userId !== 'string' || !userId) fail('unauthorized');
}

function validateKeys(body, keys) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !keys.includes(key))) fail('invalid_input');
}

function validScopes(scopes) {
  return Array.isArray(scopes) && scopes.length >= 1 && scopes.length <= 2
    && new Set(scopes).size === scopes.length && scopes.every(scope => scope === 'read' || scope === 'write');
}

function expiration(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !validDate(value.slice(0, 10))
    || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value))
    fail('invalid_input');
  const time = Date.parse(value);
  if (!(time > Date.now()) || new Date(time).getUTCFullYear() > 9999) fail('invalid_input');
  return new Date(time).toISOString();
}

// Neither Supabase errors nor fields added to this table in a future release
// should be serialized in a client response.
async function query(run) {
  let result;
  try { result = await run(); }
  catch { fail('database_error'); }
  if (!result || result.error) fail('database_error');
  return result;
}

function metadata(row, userId) {
  if (!row?.id || row.user_id !== userId) fail('database_error');
  const { id, name, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at } = row;
  return { id, name, token_prefix, scopes, expires_at, revoked_at, last_used_at, created_at };
}

export async function listTokens(client, userId) {
  validateOwner(userId);
  const tokens = [];
  const seen = new Set();
  for (;;) {
    const { data, count } = await query(() => client.from(TABLE).select(META, { count: 'exact' })
      .eq('user_id', userId).order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(tokens.length, tokens.length + PAGE_SIZE - 1));
    if (!Array.isArray(data)) fail('database_error');
    for (const row of data) {
      const token = metadata(row, userId);
      if (seen.has(token.id)) fail('database_error');
      seen.add(token.id);
      tokens.push(token);
    }
    if (Number.isInteger(count) ? tokens.length === count : data.length < PAGE_SIZE) return tokens;
    if (!data.length || (Number.isInteger(count) && tokens.length > count)) fail('database_error');
  }
}

export async function issueToken(client, userId, body) {
  validateOwner(userId);
  validateKeys(body, ['name', 'scopes', 'expires_at']);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 60 || /\p{Cc}/u.test(name) || !validScopes(body.scopes)) fail('invalid_input');
  const expires_at = expiration(body.expires_at);
  const token = 'gl_pat_' + randomBytes(32).toString('base64url');
  const { data } = await query(() => client.from(TABLE).insert({
    user_id: userId, name, token_hash: digest(token), token_prefix: token.slice(0, 15),
    scopes: body.scopes, expires_at,
  }).select(META).maybeSingle());
  return { ...metadata(data, userId), token };
}

export async function revokeToken(client, userId, body) {
  validateOwner(userId);
  validateKeys(body, ['id', 'revoked']);
  if (typeof body.id !== 'string' || !UUID.test(body.id) || body.revoked !== true) fail('invalid_input');
  const { data } = await query(() => client.from(TABLE).update({ revoked_at: new Date().toISOString() })
    .eq('user_id', userId).eq('id', body.id).is('revoked_at', null).select(META).maybeSingle());
  if (!data) fail('not_found');
  if (data.id !== body.id.toLowerCase() || !data.revoked_at) fail('database_error');
  return metadata(data, userId);
}

function checkGrant(row, scope) {
  if (!row?.id || !row.user_id || row.revoked_at !== null || !validScopes(row.scopes)
    || (row.expires_at !== null && !(Date.parse(row.expires_at) > Date.now()))) fail('unauthorized');
  if (scope !== null && !row.scopes.includes(scope)) fail('forbidden');
}

export async function authenticateToken(client, raw, scope) {
  if (typeof raw !== 'string' || !PAT.test(raw)) fail('unauthorized');
  // The unique digest is the sole lookup before the owner is known. Even the
  // issuance prefix is never used for authentication.
  const hash = digest(raw);
  const { data: row } = await query(() => client.from(TABLE).select(AUTH)
    .eq('token_hash', hash).is('revoked_at', null).maybeSingle());
  checkGrant(row, scope);
  const stamp = new Date().toISOString();
  const { data: used } = await query(() => {
    let update = client.from(TABLE).update({ last_used_at: stamp })
      .eq('user_id', row.user_id).eq('id', row.id).eq('token_hash', hash).is('revoked_at', null);
    if (row.expires_at !== null) update = update.gt('expires_at', stamp);
    return update.select(AUTH).maybeSingle();
  });
  checkGrant(used, scope);
  if (used.id !== row.id || used.user_id !== row.user_id) fail('unauthorized');
  return { user_id: used.user_id, scopes: used.scopes, expires_at: used.expires_at };
}
