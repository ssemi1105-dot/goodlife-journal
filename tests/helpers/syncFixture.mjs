import assert from 'node:assert/strict';
import { createCalendarHandler } from '../../supabase/functions/google-calendar-connect/handler.mjs';
import { encryptRefresh } from '../../supabase/functions/google-calendar-connect/google.mjs';
import { A, B } from './googleCalendarFixture.mjs';

const origin = 'https://test.example.invalid';
const encryptionKey = Buffer.alloc(32, 12).toString('base64');
const env = {
  GOOGLE_CALENDAR_APP_ORIGIN: origin, GOOGLE_CALENDAR_ENCRYPTION_KEY: encryptionKey,
  GOOGLE_CALENDAR_CLIENT_ID: 'fixture-client', GOOGLE_CALENDAR_CLIENT_SECRET: 'client-secret',
  SUPABASE_URL: 'https://db.example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'server-secret',
};
export const personal = (title, user_id = A) => ({
  id: crypto.randomUUID(), user_id, category_id: '__calendar_event', title, occurred_on: '2026-12-16',
  visibility: 'private', created_at: '2026-12-15T00:00:00Z', updated_at: '2026-12-16T00:00:00Z',
  data: { title, date: '2026-12-16', endDate: '2026-12-16', startTime: '', endTime: '', memo: 'private-memo' },
});
export const googleEvent = (summary, patch = {}) => ({
  id: crypto.randomUUID().replaceAll('-', ''), etag: '"1"', status: 'confirmed',
  summary, start: { date: '2026-12-16' }, end: { date: '2026-12-17' }, ...patch,
});

// Exercise the actual JWT handler, Google transport, planner and persistence.
// Both stores outlive a single request, including failures after a commit.
export async function setup(...records) {
  const fixture = setupUnlinked(...records);
  await fixture.connect(A);
  await fixture.connect(B);
  return fixture;
}

export function setupUnlinked(...records) {
  const connections = [], targets = [], links = [], calendars = new Map(), writes = [], calls = [];
  const grants = new Map(), revocations = [], refreshes = [];
  const issueGrant = subject => {
    const token = 'refresh-' + crypto.randomUUID();
    grants.set(token, subject);
    return token;
  };
  function withdraw(subject) {
    for (const [key, owner] of grants) if (owner === subject) grants.delete(key);
  }
  const controls = {};
  const tables = {
    tft_calendar_days: [],
    google_calendar_connections: connections, google_calendar_targets: targets, google_calendar_links: links, records,
  };
  let clock = Date.parse('2026-12-17T10:00:00Z');
  const connect = async (user_id, google_subject = user_id) => connections.push({
    user_id, google_subject, email: google_subject + '@example.invalid', revision: crypto.randomUUID(),
    connected_at: new Date(clock).toISOString(),
    scopes: ['openid','email','https://www.googleapis.com/auth/calendar.app.created'],
    refresh_ciphertext: await encryptRefresh({ encryptionKey }, user_id, google_subject, issueGrant(google_subject)),
  });
  // Model the atomic DB commit. A response may be lost *after* both the
  // application row and the sync checkpoint are visible to another request.
  async function rpc(name, params) {
    assert.equal(name, 'apply_google_calendar_event');
    const {
      p_user_id: user, p_target_id: target, p_record_id: id, p_google_id: googleId,
      p_state: state, p_base_hash: base, p_expected_updated_at: expected,
      p_patch: patch, p_next_hash: next,
    } = params;
    const failed = { data:false, error:null };
    if (expected !== null) controls.beforeLocalUpdate?.();
    const link = links.find(l => l.user_id === user && l.target_id === target && l.record_id === id
      && l.google_id === googleId && l.kind === 'event' && l.state === state && l.base_hash === base);
    if (!link) return failed;
    const row = records.find(r => r.id === id);
    if (expected === null ? Boolean(row) : (!row || row.user_id !== user || row.updated_at !== expected)) return failed;
    if (next === null && (row?.category_id !== '__calendar_event' || patch.data?.record?.id !== id
      || patch.data.record.category_id !== '__calendar_event')) return failed;
    if (row && row.category_id !== '__calendar_event' && !(row.category_id === '__trash'
      && row.data?.record?.id === id && row.data.record.category_id === '__calendar_event')) return failed;
    assert.equal(patch.category_id, next === null ? '__trash' : '__calendar_event');
    const saved = { ...structuredClone(patch), id, user_id:user };
    if (row) Object.assign(row, saved);
    else records.push({ created_at:new Date(clock).toISOString(), ...saved });
    Object.assign(link, { state:next === null ? 'deleted' : 'live', base_hash:next });
    writes.push({ table:'records', op:row ? 'update' : 'insert', user },
      { table:'google_calendar_links', op:'update', user });
    if (controls.loseLocalResponse) {
      controls.loseLocalResponse = false;
      return { error:{ code:'08001' } };
    }
    return { data:true, error:null };
  }
  function from(table) {
    const rows = tables[table];
    let op = 'read', patch, order;
    const where = {};
    function matches() {
      assert.ok(where.user_id);
      return rows.filter(r => Object.entries(where).every(([k, v]) => r[k] === v));
    }
    return {
      eq(k, v) { where[k] = v; return this; },
      order(key) { order = key; return this; },
      select() { return this; },
      insert(values) { op = 'insert'; patch = values; return this; },
      update(values) { op = 'update'; patch = values; return this; },
      delete() { op = 'delete'; return this; },
      range(start, end) {
        const filtered = matches().sort((a, b) => a[order].localeCompare(b[order]));
        return { data: structuredClone(filtered.slice(start, Math.min(start + 3, end + 1))),
          count: filtered.length + (controls.badCount && table === 'records' ? 1 : 0) };
      },
      async maybeSingle() {
        if (rows === records) assert.equal(op, 'read', 'calendar record writes must commit atomically through the RPC');
        let row;
        if (op === 'insert') {
          if (rows === connections && rows.some(r => r.user_id === patch.user_id)) return { error: { code: '23505' } };
          row = { id: crypto.randomUUID(), ...structuredClone(patch) };
          rows.push(row);
        } else {
          const found = matches();
          assert.ok(found.length <= 1);
          row = found[0];
          if (!row) return { data: null };
          if (op === 'delete') {
            if (rows === connections && controls.blockDisconnect) return { error: { code:'08001' } };
            rows.splice(rows.indexOf(row), 1);
            if (rows === targets) for (const item of [...links]) {
              if (item.target_id === row.id) links.splice(links.indexOf(item), 1);
            }
          } else if (op === 'update') {
            if (rows === connections && patch.google_subject &&
              rows.some(r => r !== row && r.google_subject === patch.google_subject)) return { error: { code: '23505' } };
            Object.assign(row, structuredClone(patch));
          }
        }
        if (op !== 'read') writes.push({ table, op, user: row.user_id });
        return { data: structuredClone(row) };
      },
    };
  }

  let version = 10;
  const googleFetch = async (url, init) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      const fields = new URLSearchParams(init.body);
      if (fields.get('grant_type') === 'authorization_code') {
        const subject = fields.get('code');
        assert.equal(fields.get('redirect_uri'), origin + '/google-calendar-callback.html');
        return Response.json({ access_token: subject, refresh_token: issueGrant(subject),
          scope:'openid email https://www.googleapis.com/auth/calendar.app.created' });
      }
      const subject = grants.get(fields.get('refresh_token'));
      refreshes.push(subject);
      if (controls.wait) await controls.wait(subject);
      if (!subject || controls.expired) return Response.json({ error:'invalid_grant' }, { status:400 });
      return Response.json({ access_token: subject });
    }
    if (url === 'https://oauth2.googleapis.com/revoke') {
      const subject = grants.get(new URLSearchParams(init.body).get('token'));
      revocations.push(subject);
      if (controls.failRevoke) return Response.json({ error:'offline' }, { status:503 });
      if (!subject) return Response.json({ error:'invalid_token' }, { status:400 });
      withdraw(subject);
      return new Response('');
    }
    const sub = init.headers.Authorization.slice(7);
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
      return Response.json({ sub, email: sub + '@example.invalid', email_verified:true });
    }
    const { method } = init, body = init.body && JSON.parse(init.body);
    const { pathname, searchParams } = new URL(url);
    const [, , , , calendarId, , eventId] = pathname.split('/').map(decodeURIComponent);
    calls.push({ sub, method, body, calendarId, eventId });
    const error = status => Response.json({ error:'secret google details' }, { status });
    if (!calendarId) {
      assert.equal(method, 'POST');
      const id = 'calendar-' + calendars.size + '@group.calendar.google.com';
      calendars.set(id, { sub, items: new Map() });
      return Response.json({ id });
    }
    const calendar = calendars.get(calendarId);
    if (!calendar || calendar.missing) return error(404);
    assert.equal(calendar.sub, sub);
    const events = calendar.items;
    if (method === 'GET' && !eventId) {
      const start = Number(searchParams.get('pageToken'));
      if (controls.failPage && start) return error(503);
      const items = [...events.values()].filter(e => e.id !== controls.omitFromList).slice(start, start + 2);
      return Response.json({ items, ...(start + 2 < events.size ? { nextPageToken: String(start + 2) } : {}) });
    }
    const existing = events.get(eventId);
    if (method === 'GET') return existing ? Response.json(existing) : error(404);
    if (method === 'POST' && events.has(body.id)) return error(409);
    if (method !== 'POST' && (!existing || controls.etagFailure || init.headers['If-Match'] !== existing.etag)) return error(412);
    const id = eventId || body.id;
    const event = { ...existing, ...body, id, etag: '"' + (++version) + '"',
      status: method === 'DELETE' ? 'cancelled' : 'confirmed' };
    events.set(id, event);
    if (controls.loseResponse) {
      controls.loseResponse = false;
      throw new Error('post-commit failure');
    }
    return method === 'DELETE' ? new Response(null, { status:204 }) : Response.json(event);
  };
  const handler = createCalendarHandler({
    env: name => env[name], now: () => clock, googleFetch,
    createClient: () => ({ from, rpc, auth: { getUser: async id => ({ data: { user: [A,B].includes(id) ? { id } : null } }) } }),
  });
  async function call(body = {}, user = A, status = 200) {
    // Ordinary requests use the latest UI snapshot. Explicit activation must
    // supply its own timestamp. Explicit undefined simulates an old client.
    const useCurrent = ['sync','pause','disconnect'].includes(body.action ?? 'sync') && body.enable !== true;
    const connectedAt = useCurrent ? connections.find(row => row.user_id === user)?.connected_at : undefined;
    const response = await handler(new Request(origin + '/functions/v1/google-calendar-connect', {
      method:'POST', headers:{ origin, authorization:'Bearer ' + user, 'content-type':'application/json' },
      body: JSON.stringify({ action:'sync', connectedAt, ...body }),
    }));
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    assert.doesNotMatch(JSON.stringify(result), /refresh-|client-secret|server-secret|private-memo|google details/);
    return result;
  }
  function events(user = A) {
    const subject = connections.find(c => c.user_id === user)?.google_subject;
    const target = targets.find(t => t.user_id === user && calendars.get(t.calendar_id)?.sub === subject);
    assert.ok(target, 'missing calendar for active account pair');
    return calendars.get(target.calendar_id).items;
  }
  return { call, records, tftDays: tables.tft_calendar_days, connections, targets, links, calendars, events, writes, calls, controls, connect,
    withdraw, refreshes, revocations, advance(ms) { clock += ms; } };
}
