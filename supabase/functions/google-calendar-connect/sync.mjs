import { eventData, projectRecord } from './projection.mjs';

const EVENT = '__calendar_event';
const TRASH = '__trash';
const BATCH = 30;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const newId = () => crypto.randomUUID().replaceAll('-', ''); // valid base32hex subset
const digest = async data => {
  if (!data) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
};

// A full snapshot is inexpensive for a private secondary calendar. Read all
// pages first, including tombstones, and fail closed on an inconsistent scan.
async function listAll(api, calendarId, guard) {
  const events = new Map(), tokens = new Set();
  let token;
  do {
    guard();
    const { items, nextPageToken } = await api.listEvents(calendarId, token).catch(error => {
      // Losing a page cursor says nothing about the calendar itself.
      if (token && error.code === 'calendar_missing') fail('sync_error');
      throw error;
    });
    for (const event of items) {
      if (!event.id || events.has(event.id)) fail('sync_error');
      events.set(event.id, event);
    }
    token = nextPageToken;
    if (token && tokens.has(token)) fail('sync_error');
    tokens.add(token);
  } while (token);
  return events;
}

async function openCalendar(storage, api, accountHash, body, guard) {
  const previous = await storage.target(accountHash);
  if (previous) {
    try {
      const events = await listAll(api, previous.calendar_id, guard);
      if (body.recreate) fail('remote_conflict');
      return { target: previous, events };
    } catch (error) {
      // A missing calendar is never an instruction to trash every event.
      if (error.code !== 'calendar_missing' || !body.recreate) throw error;
    }
  }
  if (!body.enable) fail('calendar_missing');
  guard();
  const calendar = await api.createCalendar();
  if (previous) await storage.forgetTarget(previous);
  const target = await storage.newTarget(accountHash, calendar.id);
  return { target, events: new Map() };
}

function outcome(link, local, google, cancelled, row) {
  // First writes are reserved before contacting the other system. On retry,
  // reuse the same identifier even if the first response was lost.
  if (link.state === 'sending' && !google && !cancelled) return local ? 'push' : 'deleted';
  if (link.state === 'receiving' && !row) return google ? 'pull' : 'deleted';
  if (local === google) {
    const state = local ? 'live' : 'deleted';
    return link.state === state && local === link.base_hash ? null : state;
  }
  // A DELETE may have committed before we lost the response. A subsequent
  // local restore must not be mistaken for a fresh deletion from Google.
  if (link.state === 'deleting' && local && !google) return 'push';
  if (link.kind === 'journal') {
    // Google can hide a projection, never edit or delete the source record.
    if (local && !google && local === link.base_hash) return link.state === 'hidden' ? null : 'hidden';
    return 'push';
  }
  if (local === link.base_hash) return 'pull';
  if (google === link.base_hash) return 'push';
  return 'conflict';
}

export async function reconcileCalendar({ storage, api, userId, subject, body, now = Date.now, started = now() }) {
  const guard = () => { if (now() - started > 65000) fail('sync_error'); };
  const accountHash = await digest([userId, subject]);
  const { target, events } = await openCalendar(storage, api, accountHash, body, guard);
  const [records, links] = await Promise.all([storage.records(), storage.links(target.id)]);
  const calendarId = target.calendar_id;
  const conflicts = [], work = [];
  let skipped = 0, changed = false, resolution, more = false;

  // Hash only the normalized fields shared with Google, not a row's updated_at.
  // A memo-only edit must survive an unrelated Google change without conflict.
  for (const link of links.values()) {
    const row = records.get(link.record_id);
    records.delete(link.record_id);
    let event = events.get(link.google_id);
    events.delete(link.google_id);
    for (const oldId of link.retired_ids || []) {
      if (events.has(oldId) && events.get(oldId).status !== 'cancelled') skipped++;
      events.delete(oldId);
    }
    const removed = !row || row.category_id === TRASH;
    // A purged row has no trash entry to restore. An old remote copy
    // reappearing after both deletions must not undo a permanent purge.
    if (!row && link.state === 'deleted') {
      if (event && event.status !== 'cancelled') skipped++;
      continue;
    }
    const original = row?.category_id === TRASH ? row.data?.record : row;
    if (row && (!original || original.id !== row.id || (link.kind === 'event') !== (original.category_id === EVENT))) {
      skipped++; continue;
    }
    const resource = removed ? null : projectRecord(row);
    const local = eventData(resource);
    // Google can omit an old cancelled item from its event list. Probe an
    // interrupted insert before retrying so a retired id is never reused.
    if (!event && link.state === 'sending') {
      guard();
      try { event = await api.getEvent(calendarId, link.google_id); }
      catch (error) { if (error.code !== 'remote_missing') throw error; }
    }
    const cancelled = event?.status === 'cancelled';
    const remote = cancelled ? null : eventData(event);
    if ((!removed && !local) || (event && !cancelled && !remote)) { skipped++; continue; }
    const localHash = await digest(local), googleHash = await digest(remote);
    const action = outcome(link, localHash, googleHash, cancelled, row);
    if (!action) continue;
    const task = { action, link, row, resource, remote, event, localHash, googleHash };
    if (action === 'conflict') {
      const id = await digest([target.id, link.record_id, link.google_id, row?.updated_at, event?.etag, localHash, googleHash]);
      if (body.resolve?.id === id) {
        resolution = { ...task, action: body.resolve.choice === 'local' ? 'push' : 'pull' };
      } else if (conflicts.length < 20) conflicts.push({ id, local, google: remote });
    } else work.push(task);
  }
  if (body.resolve && !resolution) fail('stale_conflict');
  if (resolution) work.unshift(resolution);

  for (const event of events.values()) {
    if (event.status === 'cancelled') continue;
    const remote = eventData(event);
    // Only our service-side mapping identifies a local row. Ignore unbound
    // projections copied within Google; never turn them into new schedules.
    if (!remote || event.extendedProperties?.private?.goodlife) { skipped++; continue; }
    work.push({ action: 'pull', event, remote, googleHash: await digest(remote) });
  }
  for (const row of records.values()) {
    const resource = projectRecord(row);
    if (!resource) continue; // includes trash, monthly/annual entries and non-record settings
    const local = eventData(resource);
    if (!local) { skipped++; continue; }
    work.push({ action: 'push', row, resource, localHash: await digest(local) });
  }

  for (const [index, task] of work.entries()) {
    if (index >= BATCH || (index > 0 && now() - started > 40000)) { more = true; break; }
    guard();
    const { row, resource, event, remote, localHash, googleHash, action } = task;
    let link = task.link;
    // Confirm missing IDs only within the bounded batch. If the event is
    // actually present, re-read both sides instead of acting on the stale list.
    if (!event && (link?.state === 'live' || link?.state === 'deleting')) {
      try {
        const current = await api.getEvent(calendarId, link.google_id);
        if (current.status !== 'cancelled') fail('remote_conflict');
      } catch (error) { if (error.code !== 'remote_missing') throw error; }
    }
    const save = async (state, base_hash, fields = {}) => {
      guard();
      link = await storage.saveLink(target.id, link, { ...link, ...fields, state, base_hash });
    };
    if (action === 'pull') {
      if (!link) await save('receiving', googleHash, {
        record_id: crypto.randomUUID(), google_id: event.id, source: 'google', kind: 'event',
      });
      // Compare the local revision again in the conditional UPDATE. Even a
      // conflict choice cannot overwrite a record changed since the scan.
      guard();
      await storage.saveEvent(link, row, remote, googleHash);
      changed = true;
    } else if (action === 'push') {
      await storage.checkLocal(link?.record_id || row.id, row);
      guard();
      if (!resource) {
        if (link.state !== 'deleting') await save('deleting', googleHash);
        guard();
        await api.deleteEvent(calendarId, link.google_id, event.etag);
        await save('deleted', null);
      } else {
        if (remote) {
          await api.patchEvent(calendarId, link.google_id, event.etag, resource);
        } else {
          // Never advance the previous reservation's baseline on a retry:
          // a delayed successful insert may still have the original title.
          if (link?.state !== 'sending' || event?.status === 'cancelled') {
            await save('sending', localHash, {
              record_id: row.id, google_id: newId(),
              source: link?.source || 'goodlife', kind: row.category_id === EVENT ? 'event' : 'journal',
            });
          }
          guard();
          await api.insertEvent(calendarId, { ...resource, id: link.google_id,
            extendedProperties: { private: { goodlife: link.kind } } });
        }
        await save('live', localHash);
      }
    } else {
      await save(action, localHash);
    }
  }
  return { more, changed, conflicts, skipped };
}
