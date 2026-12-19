import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { gateway } from '../../api/muse.js';
import { createMuseHandler } from '../../server/muse/handler.mjs';

export const A = randomUUID(), B = randomUUID();
export const login = 'app.session.a', otherLogin = 'app.session.b';
const key = 'test-server-only-value';
export function makeRow(owner, category = 'meeting', changes = {}) {
  return {
    id: randomUUID(), user_id: owner, category_id: category, occurred_on: '2026-12-17',
    data: { date: '2026-12-17', meetingName: '점심' }, title: '점심',
    rating: null, amount: 0, income_amount: 0, created_at: '2026-12-17T00:00:00Z',
    updated_at: '2026-12-17T00:00:00Z', ...changes,
  };
}

export function fixture({ tmdbFetch, tmdbKey } = {}) {
  const tables = { records: [], app_settings: [], api_tokens: [] };
  const trace = [];
  const options = {};
  // Run the real Supabase Auth and PostgREST clients over a closed, in-memory
  // HTTP transport. It deliberately has service-role visibility across owners.
  const fakeHttp = async (input, init) => {
    const url = new URL(input);
    const headers = new Headers(init.headers);
    if (url.pathname === '/auth/v1/user') {
      const bearer = headers.get('authorization');
      const id = bearer === 'Bearer ' + login ? A : bearer === 'Bearer ' + otherLogin ? B : null;
      if (id) return Response.json({ id, is_anonymous: Boolean(options.anonymous) });
      return Response.json({ message: key }, { status: 401 });
    }
    const table = url.pathname.split('/').at(-1);
    const rows = tables[table];
    const params = Object.fromEntries(url.searchParams);
    const body = init.body && JSON.parse(init.body);
    const method = init.method;
    trace.push({ table, params, method, body });
    if (!rows || options.dbError) return Response.json({ message: key, code: 'test' }, { status: 400 });
    if (method === 'POST') {
      const row = { id: randomUUID(), created_at: new Date().toISOString(),
        ...(table === 'api_tokens' && { revoked_at: null, last_used_at: null }), ...body };
      rows.push(row);
      return Response.json([row], { status: 201 });
    }
    if (table === 'records' && method === 'PATCH') options.beforeWrite?.();
    const matches = rows.filter(row => Object.entries(params).every(([name, filter]) => {
      if (['select','order','limit','offset'].includes(name)) return true;
      if (filter === 'is.null') return row[name] === null;
      if (filter.startsWith('in.(')) return filter.slice(4, -1).split(',').includes(row[name]);
      if (filter.startsWith('gt.')) return Date.parse(row[name]) > Date.parse(filter.slice(3));
      return filter === 'eq.' + row[name];
    }));
    if (method === 'PATCH') {
      for (const row of matches) Object.assign(row, body);
      return Response.json(matches);
    }
    if (table === 'records' && options.badOwner) return Response.json([makeRow(B)]);
    const start = Number(params.offset || 0);
    // Simulate a project with a very small page limit.
    const page = matches.slice(start, start + Math.min(3, Number(params.limit || 100)));
    return Response.json(page, { headers: { 'Content-Range': start + '-' + (start + page.length - 1) + '/' + matches.length } });
  };
  const edge = createMuseHandler({
    tmdbFetch,
    env: k => ({ SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_ROLE_KEY: key, TMDB_API_KEY: tmdbKey })[k],
    createClient: (url, secret, config) => createClient(url, secret, { ...config, global: { fetch: fakeHttp } }),
  });
  const base = 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co';
  const app = gateway({ VITE_SUPABASE_URL: base }, async (url, init) => {
    if (!url.startsWith(base + '/functions/v1/muse-api/api/') || init.redirect !== 'error'
        || new Headers(init.headers).has('cookie')) throw new Error('Invalid destination');
    return edge(new Request(url, init));
  });
  async function call(path, bearer, method = 'GET', body, status = 200, type = 'application/json') {
    const response = await app(new Request('https://app.invalid/api/' + path, {
      method, headers: { ...(bearer && { Authorization: 'Bearer ' + bearer }), Cookie: 'ignored', 'Content-Type': type },
      body: typeof body === 'string' ? body : body == null ? undefined : JSON.stringify(body),
    }));
    const value = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + (value.error?.code || 'ok'));
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.ok(!JSON.stringify(value).includes(key));
    if (tmdbKey) assert.ok(!JSON.stringify(value).includes(tmdbKey));
    assert.ok(!JSON.stringify(value).includes('token_hash'));
    if (status >= 400) {
      assert.deepEqual(Object.keys(value), ['error']);
      if (value.error.code === 'tmdb_ambiguous') {
        assert.equal(status, 409);
        assert.deepEqual(Object.keys(value.error).sort(), ['candidates','code','message']);
      } else assert.deepEqual(Object.keys(value.error).sort(), ['code','message']);
    }
    return value;
  }
  async function issue(scopes = ['read', 'write'], actor = login) {
    return (await call('tokens', actor, 'POST', { name: 'Muse', scopes, expires_at: null }, 201)).data;
  }
  return { call, issue, trace, tables, options, edge };
}
