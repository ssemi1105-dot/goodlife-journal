import test from 'node:test';
import assert from 'node:assert/strict';
import { createCalendarApi } from '../supabase/functions/google-calendar-connect/calendarApi.mjs';
import { encryptRefresh } from '../supabase/functions/google-calendar-connect/google.mjs';

const config = {
  clientId: 'fixture.apps.googleusercontent.com', clientSecret: 'secret=+&',
  encryptionKey: Buffer.alloc(32, 10).toString('base64'),
};
const userId = 'owner';
const profile = { sub: 'subject', email: 'alice@example.invalid', email_verified: true };
const scopes = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.app.created'];
const tokens = { access_token: 'server-only-access', token_type: 'Bearer', scope: scopes.join(' ') };
const refresh = 'server-only-refresh=+&';
const row = {
  user_id: userId, google_subject: profile.sub, scopes,
  refresh_ciphertext: await encryptRefresh(config, userId, profile.sub, refresh),
};
const calendarId = 'c_1xZ@group.calendar.google.com';
const base = 'https://www.googleapis.com/calendar/v3/calendars';
const resource = {
  id: '0af1b', etag: '"123"', summary: '약속', status: 'confirmed',
  start: { date: '2026-12-17' }, end: { date: '2026-12-18' },
};
const problem = code => ({ code, message: code });

function fixture(responses = [], { token = tokens, identity = profile, connection = row } = {}) {
  const calls = [];
  const queue = [token, identity, ...responses];
  const googleFetch = async (url, init) => {
    calls.push({ url: new URL(url), ...init });
    const reply = queue.shift();
    if (reply instanceof Error) throw reply;
    return reply instanceof Response ? reply : Response.json(reply);
  };
  return { calls, api: createCalendarApi({ userId, config, row: connection, googleFetch }) };
}

test('Calendar uses only the encrypted owner grant and a freshly verified subject', async () => {
  const { calls, api } = fixture([], { token: { access_token: tokens.access_token } });
  const client = await api;
  assert.equal(JSON.stringify(client), '{}');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.href, 'https://oauth2.googleapis.com/token');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0].body)), {
    client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'refresh_token', refresh_token: refresh,
  });
  assert.equal(calls[1].url.href, 'https://openidconnect.googleapis.com/v1/userinfo');
  assert.equal(calls[1].headers.Authorization, 'Bearer ' + tokens.access_token);

  for (const [options, expected, callCount] of [
    [{ connection: { ...row, user_id: 'other' } }, 'account_mismatch', 0],
    [{ connection: { ...row, google_subject: 'other' } }, 'crypto_error', 0],
    [{ token: Response.json({ error: 'invalid_grant' }, { status: 400 }) }, 'invalid_grant', 1],
    [{ token: { ...tokens, scope: 'openid email https://www.googleapis.com/auth/calendar' } }, 'missing_scope', 1],
    [{ token: { ...tokens, scope: undefined }, connection: { ...row, scopes: [] } }, 'missing_scope', 1],
    [{ identity: { ...profile, sub: 'other' } }, 'account_mismatch', 2],
    [{ identity: { ...profile, email_verified: false } }, 'identity_failed', 2],
  ]) {
    const rejected = fixture([], options);
    await assert.rejects(rejected.api, problem(expected));
    assert.equal(rejected.calls.length, callCount);
  }
});

test('creates a secondary Seoul calendar and gets complete pages including tombstones and recurring masters', async () => {
  const calendar = { id: calendarId, summary: 'Goodlife', timeZone: 'Asia/Seoul' };
  const page = { items: [resource, { id: 'gone', status: 'cancelled' }], nextPageToken: 'abc+&=/?' };
  const { calls, api } = fixture([calendar, page, { kind: 'calendar#events', nextSyncToken: 'done' }, resource]);
  const client = await api;
  assert.deepEqual(await client.createCalendar(), calendar);
  assert.deepEqual(await client.listEvents(calendarId), page);
  assert.deepEqual(await client.listEvents(calendarId, page.nextPageToken), { items: [], nextPageToken: undefined });
  assert.deepEqual(await client.getEvent(calendarId, resource.id), resource);
  const [, , create, list, next, get] = calls;
  assert.equal(create.url.origin + create.url.pathname, base);
  assert.equal(create.method, 'POST');
  assert.deepEqual(JSON.parse(create.body), { summary: 'Goodlife', timeZone: 'Asia/Seoul' });
  const events = base + '/' + encodeURIComponent(calendarId) + '/events';
  for (const call of [list, next]) {
    assert.equal(call.url.origin + call.url.pathname, events);
    assert.equal(call.method, 'GET');
    assert.equal(call.url.searchParams.get('showDeleted'), 'true');
    assert.equal(call.url.searchParams.get('singleEvents'), 'false');
    assert.equal(call.url.searchParams.has('timeMin'), false);
    assert.doesNotMatch(call.url.searchParams.get('fields'), /description|email|location|attachments/);
  }
  assert.equal(next.url.searchParams.get('pageToken'), page.nextPageToken);
  assert.equal(get.url.origin + get.url.pathname, events + '/' + resource.id);
  for (const call of calls) {
    assert.equal(call.redirect, 'error');
    assert.equal(call.credentials, 'omit');
    assert.ok(call.signal instanceof AbortSignal);
    assert.equal(call.url.href.includes('server-only'), false);
  }
  for (const call of calls.slice(2)) assert.equal(call.headers.Authorization, 'Bearer ' + tokens.access_token);
});

test('writes use a deterministic id, private metadata, no financial or guest fields, and conditional mutations', async () => {
  const { api, calls } = fixture([resource, resource, new Response(null, { status: 204 })]);
  const client = await api;
  const allowed = {
    summary: resource.summary, start: resource.start, end: resource.end, extendedProperties: { private: { gl: 'owned' } },
  };
  assert.deepEqual(await client.insertEvent(calendarId, {
    ...resource, amount: 10000, description: 'secret memo', attendees: [{ email: 'guest@example.invalid' }],
    extendedProperties: { ...allowed.extendedProperties, shared: { privateMemo: 'secret' } },
  }), resource);
  await client.patchEvent(calendarId, resource.id, resource.etag, { summary: '수정', id: 'change', location: 'secret' });
  assert.equal(await client.deleteEvent(calendarId, resource.id, resource.etag), undefined);
  const [, , insert, patch, remove] = calls;
  assert.deepEqual([insert.method, patch.method, remove.method], ['POST', 'PATCH', 'DELETE']);
  assert.deepEqual(JSON.parse(insert.body), { id: resource.id, ...allowed });
  assert.deepEqual(JSON.parse(patch.body), { summary: '수정' });
  assert.equal(remove.body, undefined);
  for (const call of [patch, remove]) {
    assert.equal(call.headers['If-Match'], resource.etag);
    assert.ok(call.url.pathname.endsWith('/events/' + resource.id));
  }
  for (const call of calls.slice(2)) assert.equal(call.url.searchParams.get('sendUpdates'), 'none');
});

test('PATCH removes the previous time representation when switching all-day and timed events', async () => {
  const { api, calls } = fixture([resource, resource]);
  const client = await api;
  const timed = {
    start: { dateTime: '2026-12-17T09:00:00+09:00', timeZone: 'Asia/Seoul' },
    end: { dateTime: '2026-12-17T10:00:00+09:00', timeZone: 'Asia/Seoul' },
  };
  await client.patchEvent(calendarId, resource.id, resource.etag, timed);
  await client.patchEvent(calendarId, resource.id, resource.etag, resource);
  for (const key of ['start', 'end']) {
    assert.deepEqual(JSON.parse(calls[2].body)[key], { ...timed[key], date: null });
    assert.deepEqual(JSON.parse(calls[3].body)[key], { ...resource[key], dateTime: null, timeZone: null });
  }
});

test('invalid paths, primary calendar aliases and unconditional changes never reach Google Calendar', async () => {
  const { api, calls } = fixture();
  const client = await api;
  for (const calendar of ['primary', 'PRIMARY', profile.email, '..', '../primary', '%70rimary', '//host', '']) {
    await assert.rejects(client.listEvents(calendar), problem('calendar_missing'));
  }
  for (const id of [null, '..', '../events', '%2f', 'id?sendUpdates=all']) {
    await assert.rejects(client.getEvent(calendarId, id), problem('google_error'));
  }
  for (const etag of [undefined, '', '*', 'one,two', 'tag\r\nx: y']) {
    await assert.rejects(client.deleteEvent(calendarId, resource.id, etag), problem('remote_conflict'));
    await assert.rejects(client.patchEvent(calendarId, resource.id, etag, resource), problem('remote_conflict'));
  }
  assert.equal(calls.length, 2);
});

test('provider errors are sanitized and classify conflicts, absent resources, invalid grants and quotas', async () => {
  for (const [response, code, list = false] of [
    [new Error(refresh), 'google_error'],
    [new Response(refresh, { status: 502 }), 'google_error'],
    [new Response(refresh, { status: 404 }), 'calendar_missing', true],
    [new Response(refresh, { status: 410 }), 'sync_error', true],
    [new Response(refresh, { status: 404 }), 'remote_missing'],
    [new Response(refresh, { status: 410 }), 'remote_missing'],
    [new Response(refresh, { status: 409 }), 'remote_conflict'],
    [new Response(refresh, { status: 412 }), 'remote_conflict'],
    [new Response(refresh, { status: 401 }), 'invalid_grant'],
    [new Response(refresh, { status: 403 }), 'missing_scope'],
    [new Response(refresh, { status: 429 }), 'rate_limited'],
    [Response.json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, { status: 403 }), 'rate_limited'],
    [{ id: 'wrong-id' }, 'google_error'],
    [{ items: [{}] }, 'google_error', true],
    [{}, 'google_error', true],
    [{ items: [], accessRole: 'reader' }, 'missing_scope', true],
  ]) {
    const client = await fixture([response]).api;
    await assert.rejects(list ? client.listEvents(calendarId) : client.getEvent(calendarId, resource.id), err => {
      assert.equal(err.code, code);
      assert.equal(err.message, code);
      assert.equal(JSON.stringify(err).includes(refresh), false);
      assert.equal(err.cause, undefined);
      return true;
    });
  }
});
