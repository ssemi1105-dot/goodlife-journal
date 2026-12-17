import { refreshGoogle } from './google.mjs';

const BASE = 'https://www.googleapis.com/calendar/v3/calendars';
// No descriptions, attendee identities, locations, conference details or files.
const EVENT_FIELDS = 'id,etag,status,summary,start,end,updated,extendedProperties/private,recurrence,'
  + 'recurringEventId,eventType,attendees/responseStatus,attendeesOmitted,organizer/self,locked,endTimeUnspecified';
const fail = code => { throw Object.assign(new Error(code), { code }); };

function checkCalendar(id) {
  // Only opaque secondary calendar IDs obtained server-side from calendars.insert.
  // Never accept Google's primary alias, a user's email, or a path fragment.
  if (typeof id !== 'string' || /^primary$/i.test(id)
    || !/^[a-z0-9_-]+(?:@group\.calendar\.google\.com)?$/i.test(id)) fail('calendar_missing');
  return id;
}

function eventsPath(calendarId) {
  return '/' + encodeURIComponent(checkCalendar(calendarId)) + '/events';
}

function eventPath(calendarId, eventId) {
  if (typeof eventId !== 'string' || !/^[a-z0-9_-]{1,1024}$/i.test(eventId)) fail('google_error');
  return eventsPath(calendarId) + '/' + encodeURIComponent(eventId);
}

function ifMatch(etag) {
  if (typeof etag !== 'string' || !/^(?:"[\x21\x23-\x7e]+"|[a-z0-9_-]+)$/i.test(etag)) fail('remote_conflict');
  return { 'If-Match': etag };
}

// Keep the wire format small even if a caller supplies a whole record by mistake.
function eventBody({ summary, start, end, extendedProperties }, patch = false) {
  // PATCH merges nested objects. Clear the mutually exclusive field to allow
  // a timed event to become all-day, and vice versa, without stale values.
  const unset = patch ? null : undefined;
  const when = time => time && {
    date: time.date ?? unset, dateTime: time.dateTime ?? unset, timeZone: time.timeZone ?? unset,
  };
  return {
    summary, start: when(start), end: when(end),
    extendedProperties: extendedProperties?.private ? { private: extendedProperties.private } : undefined,
  };
}

async function checkStatus(response, listing) {
  const status = response.status;
  if (status === 410 && listing) fail('sync_error');
  if (status === 404 || status === 410) fail(listing ? 'calendar_missing' : 'remote_missing');
  if (status === 409 || status === 412) fail('remote_conflict');
  if (status === 401) fail('invalid_grant');
  if (status === 429) fail('rate_limited');
  if (status === 403) {
    const body = await response.json().catch(() => null);
    const errors = body?.error?.errors;
    if (Array.isArray(errors) && errors.some(e => e?.domain === 'usageLimits'
      || ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded'].includes(e?.reason))) fail('rate_limited');
    fail('missing_scope');
  }
  if (!response.ok) fail('google_error');
}

export async function createCalendarApi({ config, userId, row, googleFetch = fetch }) {
  const access = await refreshGoogle(config, userId, row, googleFetch);

  async function request(method, path, params, body, headers) {
    const url = BASE + path + '?' + new URLSearchParams(params);
    let response;
    try {
      response = await googleFetch(url, {
        method, redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + access, ...(body && { 'Content-Type': 'application/json' }), ...headers },
        body: body && JSON.stringify(body),
      });
    } catch { fail('google_error'); }
    await checkStatus(response, params.showDeleted === 'true');
    if (method === 'DELETE') return;
    const data = await response.json().catch(() => null);
    if (!data || data.error || typeof data !== 'object' || Array.isArray(data)) fail('google_error');
    return data;
  }

  async function event(method, path, id, body, headers) {
    const params = method === 'GET' ? {} : { sendUpdates: 'none' };
    const result = await request(method, path, { ...params, fields: EVENT_FIELDS }, body, headers);
    if (!result.id || result.id !== id) fail('google_error');
    return result;
  }

  return {
    async createCalendar() {
      const calendar = await request('POST', '', { fields: 'id,summary,timeZone' },
        { summary: 'Goodlife', timeZone: 'Asia/Seoul' });
      checkCalendar(calendar.id);
      return calendar;
    },
    async listEvents(calendarId, pageToken) {
      const data = await request('GET', eventsPath(calendarId), {
        showDeleted: 'true', singleEvents: 'false', maxResults: '1000', timeZone: 'Asia/Seoul',
        fields: 'kind,accessRole,nextPageToken,nextSyncToken,items(' + EVENT_FIELDS + ')',
        ...(pageToken && { pageToken }),
      });
      if (data.accessRole && data.accessRole !== 'owner') fail('missing_scope');
      // A malformed or partial response must never be mistaken for an empty calendar.
      if (data.kind === 'calendar#events' && data.items === undefined
        && (data.nextPageToken || data.nextSyncToken)) data.items = [];
      if (!Array.isArray(data.items) || data.items.some(item => !item?.id || typeof item.id !== 'string')
        || (data.nextPageToken !== undefined && typeof data.nextPageToken !== 'string')) fail('google_error');
      return { items: data.items, nextPageToken: data.nextPageToken };
    },
    async getEvent(calendarId, id) {
      return event('GET', eventPath(calendarId, id), id);
    },
    async insertEvent(calendarId, resource) {
      // Caller-supplied deterministic ID allows recovery if the response is lost.
      if (!resource?.id) fail('google_error');
      return event('POST', eventsPath(calendarId), resource.id, { id: resource.id, ...eventBody(resource) });
    },
    async patchEvent(calendarId, id, etag, patch) {
      return event('PATCH', eventPath(calendarId, id), id, eventBody(patch, true), ifMatch(etag));
    },
    async deleteEvent(calendarId, id, etag) {
      await request('DELETE', eventPath(calendarId, id), { sendUpdates: 'none' }, undefined, ifMatch(etag));
    },
  };
}
