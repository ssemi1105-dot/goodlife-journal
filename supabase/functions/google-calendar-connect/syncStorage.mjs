const TARGETS = 'google_calendar_targets';
const LINKS = 'google_calendar_links';
const EVENT = '__calendar_event';
const TRASH = '__trash';
const fail = code => { throw Object.assign(new Error(code), { code }); };

function check(error) {
  if (!error) return;
  if (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error.code)) fail('config_error');
  if (error.code === '23505') fail('remote_conflict');
  fail('database_error');
}

// A missing row can mean a deletion. Never reconcile an incomplete snapshot.
// Stable UUID ordering and exact counts also work with small PostgREST page limits.
async function allPages(query, key, userId, targetId) {
  const rows = new Map();
  let total;
  do {
    const { data, count, error } = await query().order(key).range(rows.size, rows.size + 249);
    check(error);
    if (!Number.isInteger(count) || (total !== undefined && total !== count)
      || !Array.isArray(data) || (!data.length && rows.size !== count)) fail('sync_error');
    total = count;
    for (const entry of data) {
      if (!entry[key] || entry.user_id !== userId || (targetId && targetId !== entry.target_id)
        || rows.has(entry[key])) fail('sync_error');
      rows.set(entry[key], entry);
    }
  } while (rows.size < total);
  if (rows.size !== total) fail('sync_error');
  return rows;
}

function eventPatch(record, incoming) {
  const old = record?.category_id === TRASH ? record.data?.record : record;
  if (record && (old?.category_id !== EVENT || old.id !== record.id)) fail('sync_error');
  const common = { visibility: 'private', amount: 0, income_amount: 0, rating: null };
  if (!incoming) {
    if (record?.category_id !== EVENT) fail('sync_error');
    const { id, category_id, title, occurred_on, created_at, data } = record;
    return { ...common, category_id: TRASH, title: '', data: { record: {
      id, category_id, title, occurred_on, created_at, data, amount: 0, income_amount: 0, rating: null,
    } } };
  }
  return { ...common, category_id: EVENT, title: incoming.title, occurred_on: incoming.date,
    data: { ...incoming, memo: old?.data?.memo ?? '' } };
}

export function syncStorage(client, userId, now) {
  const owned = query => query.eq('user_id', userId);
  async function single(query, required = true) {
    const { data, error } = await query.maybeSingle();
    check(error);
    if (!data && required) fail('remote_conflict');
    if (data && data.user_id !== userId) fail('database_error');
    return data;
  }
  return {
    target: accountHash => single(owned(client.from(TARGETS).select('*')).eq('account_hash', accountHash), false),
    newTarget: (accountHash, calendarId) => single(client.from(TARGETS).insert({
      user_id: userId, account_hash: accountHash, calendar_id: calendarId,
    }).select('*')),
    forgetTarget: target => single(owned(client.from(TARGETS).delete())
      .eq('id', target.id).eq('account_hash', target.account_hash).select('user_id')),
    async records() {
      const read = table => allPages(() => owned(client.from(table)
        .select('id,user_id,category_id,occurred_on,title,data,created_at,updated_at', { count: 'exact' })), 'id', userId);
      const [records, days] = await Promise.all([read('records'), read('tft_calendar_days')]);
      // Only the opt-in view can publish a daily result, never an editable record.
      for (const [id, row] of records) if (row.category_id === '__tft_day') records.delete(id);
      for (const [id, day] of days) {
        if (records.has(id) || day.category_id !== '__tft_day') fail('sync_error');
        records.set(id, day);
      }
      return records;
    },
    links: targetId => allPages(() => owned(client.from(LINKS).select('*', { count: 'exact' }))
      .eq('target_id', targetId), 'record_id', userId, targetId),
    async saveLink(targetId, previous, next) {
      const { state, base_hash, google_id } = next;
      // A restored app row gets a new Google id. Later undeleting the old
      // Google copy should not turn it into a second Goodlife event.
      const retired = previous && google_id !== previous.google_id
        ? { retired_ids: [...(previous.retired_ids || []), previous.google_id] } : {};
      const query = previous ? owned(client.from(LINKS).update({ state, base_hash, google_id, ...retired }))
        .eq('target_id', targetId).eq('record_id', previous.record_id).eq('google_id', previous.google_id)
        .eq('state', previous.state)
        : client.from(LINKS).insert({ ...next, user_id: userId, target_id: targetId });
      if (previous?.base_hash) query.eq('base_hash', previous.base_hash);
      const saved = await single(query.select('*'));
      if (saved.target_id !== targetId || saved.record_id !== next.record_id) fail('database_error');
      return saved;
    },
    async saveEvent(link, record, incoming, nextHash) {
      const recordId = link.record_id;
      if (link.user_id !== userId || link.kind !== 'event') fail('sync_error');
      if (record && (record.id !== recordId || record.user_id !== userId || !record.updated_at)) fail('sync_error');
      const patch = eventPatch(record, incoming);
      patch.updated_at = new Date(Math.max(now(), (Date.parse(record?.updated_at) || 0) + 1)).toISOString();
      const { data, error } = await client.rpc('apply_google_calendar_event', {
        p_user_id: userId, p_target_id: link.target_id, p_record_id: recordId, p_google_id: link.google_id,
        p_state: link.state, p_base_hash: link.base_hash, p_expected_updated_at: record?.updated_at ?? null,
        p_patch: patch, p_next_hash: nextHash,
      });
      check(error);
      if (data !== true) fail('remote_conflict');
    },
    async checkLocal(recordId, record) {
      const read = table => single(owned(client.from(table).select('id,user_id,category_id,updated_at'))
        .eq('id', recordId), false);
      // Recheck consent immediately before publishing or withdrawing a day.
      const current = record?.category_id === '__tft_day' ? await read('tft_calendar_days')
        : await read('records') || (!record ? await read('tft_calendar_days') : null);
      if (current?.updated_at !== record?.updated_at || current?.category_id !== record?.category_id) fail('remote_conflict');
    },
  };
}
