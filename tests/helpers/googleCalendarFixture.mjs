import { createCalendarHandler } from '../../supabase/functions/google-calendar-connect/handler.mjs';

export const A = '11111111-1111-4111-8111-111111111111';
export const B = '22222222-2222-4222-8222-222222222222';

// Snapshot reads, owner + revision predicates and both unique indexes behave
// like the PostgREST queries used by the Edge Function.
function database() {
  const rows = new Map(), log = [];
  const db = {
    rows, log,
    from(table) {
      let op = 'read', fields = '*', patch;
      const where = {};
      return {
        select(value) { fields = value; return this; },
        eq(key, value) { where[key] = value; return this; },
        insert(value) { op = 'insert'; patch = value; return this; },
        update(value) { op = 'update'; patch = value; return this; },
        delete() { op = 'delete'; return this; },
        async maybeSingle() {
          log.push({ table, op, fields, where });
          if (db.error) return { error: { code: db.error, message: 'private database details' } };
          const match = [...rows.values()].find(row => Object.entries(where).every(([k, v]) => row[k] === v));
          if (!match && op !== 'insert') return { data: null };
          const row = op === 'insert' ? patch : { ...match, ...patch };
          if ((op === 'insert' && rows.has(row.user_id)) || (row.google_subject && [...rows.values()].some(
            other => other.user_id !== row.user_id && other.google_subject === row.google_subject))) {
            return { error: { code: '23505', message: 'private account details' } };
          }
          if (op === 'delete') rows.delete(row.user_id);
          if (op === 'update' || op === 'insert') rows.set(row.user_id, structuredClone(row));
          const data = fields === '*' ? row : Object.fromEntries(fields.split(',').map(key => [key, row[key]]));
          return { data: structuredClone(data) };
        },
      };
    },
  };
  return db;
}

export function calendarBackend(origin) {
  const db = database();
  const env = {
    GOOGLE_CALENDAR_APP_ORIGIN: origin + '/',
    GOOGLE_CALENDAR_CLIENT_ID: 'mock-client',
    GOOGLE_CALENDAR_CLIENT_SECRET: 'mock-secret',
    GOOGLE_CALENDAR_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    SUPABASE_URL: 'https://db.example.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'mock-server-key',
  };
  const google = { exchanges: [], revoked: [] };
  const authCalls = [];
  const auth = {
    async getUser(token) {
      authCalls.push(token);
      if (token === 'anonymous') return { data: { user: { id: A, is_anonymous: true } } };
      const id = { alice: A, bob: B }[token];
      return id ? { data: { user: { id } } } : { error: new Error('bad session') };
    },
  };
  let now = Date.parse('2026-12-17T02:00:00Z');
  const handler = createCalendarHandler({
    createClient: () => ({ from: db.from, auth }),
    env: key => env[key],
    now: () => now,
    async googleFetch(url, init) {
      const body = new URLSearchParams(init.body);
      if (url === 'https://oauth2.googleapis.com/token') {
        const code = body.get('code');
        google.exchanges.push(Object.fromEntries(body));
        if (google.onExchange) await google.onExchange();
        if (code === 'denied') return Response.json({ error: 'invalid_grant', error_description: 'private' }, { status: 400 });
        return Response.json({
          scope: 'openid email https://www.googleapis.com/auth/calendar.app.created',
          access_token: 'access-' + code, refresh_token: 'refresh-' + code,
        });
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        const name = init.headers.Authorization.endsWith('bob') ? 'bob' : 'alice';
        return Response.json({ sub: 'sub-' + name, email: name + '@example.invalid', email_verified: true });
      }
      if (url === 'https://oauth2.googleapis.com/revoke') {
        google.revoked.push(body.get('token'));
        if (google.onRevoke) await google.onRevoke();
        return new Response(null, { status: 200 });
      }
      throw new Error('Unexpected provider endpoint');
    },
  });
  return { env, db, authCalls, google, handler, advance(ms) { now += ms; } };
}
