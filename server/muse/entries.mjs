import { randomUUID } from 'node:crypto';
import { CATEGORY_MAP } from '../../src/data/categoryDefinitions.js';
import { validDate } from '../../src/utils/isoDate.js';
import {
  filterRecords, flattenSearchText, getRecordFinanceValue, newestRecordsFirst, planInvestmentChange,
  recordAmount, recordDate,
} from '../../src/utils/recordUtils.js';
import { prepareApiEntry, publicData } from './fields.mjs';
import { fail, requireKeys } from './http.mjs';

const columns = 'id,user_id,category_id,title,occurred_on,amount,income_amount,rating,data,created_at,updated_at';
const categoryIds = Object.keys(CATEGORY_MAP);
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const known = id => typeof id === 'string' && Object.hasOwn(CATEGORY_MAP, id);
const isNumber = value => /^\d{1,13}(?:\.\d{1,4})?$/.test(value);

export function parseFilters(params, summary) {
  const allowed = summary ? ['from', 'to', 'category_id'] : [
    'category_id', 'from', 'to', 'q', 'min_amount', 'max_amount', 'min_rating', 'page', 'page_size',
  ];
  const raw = {};
  for (const [key, value] of params) {
    if (!allowed.includes(key) || Object.hasOwn(raw, key) || !value.trim()) fail('invalid_input');
    raw[key] = value.trim();
  }
  for (const key of ['from', 'to']) if (raw[key] && !validDate(raw[key])) fail('invalid_input');
  if (raw.from && raw.to && raw.to < raw.from) fail('invalid_input');
  if (raw.category_id && !known(raw.category_id)) fail('invalid_input');
  if (raw.q && (raw.q.length > 120 || /\p{Cc}/u.test(raw.q))) fail('invalid_input');
  for (const key of ['min_amount', 'max_amount', 'min_rating']) {
    if (raw[key] && !isNumber(raw[key])) fail('invalid_input');
  }
  if (Number(raw.min_amount) > Number(raw.max_amount) || Number(raw.min_rating) > 5) fail('invalid_input');
  function integer(key, fallback, max) {
    if (!raw[key]) return fallback;
    if (!/^[1-9]\d*$/.test(raw[key]) || Number(raw[key]) > max) fail('invalid_input');
    return Number(raw[key]);
  }
  return {
    page: integer('page', 1, 1000000), pageSize: integer('page_size', 20, 100),
    categoryId: raw.category_id, dateFrom: raw.from, dateTo: raw.to, query: raw.q,
    minAmount: raw.min_amount, maxAmount: raw.max_amount, minRating: raw.min_rating,
  };
}

function verify(row, owner, categoryId, id) {
  if (!row || row.user_id !== owner || !known(row.category_id) || !row.id ||
      (categoryId && row.category_id !== categoryId) || (id && row.id !== id)) fail('database_error');
}

// Only the authenticated owner and the 26 journal categories are candidates.
// Hidden categories are still personal entries. Neither trash nor calendar
// events nor rows joined through friendships belong to this API.
function owned(client, owner, categoryId, count = false) {
  const query = client.from('records').select(columns, count ? { count: 'exact' } : {})
    .eq('user_id', owner);
  return categoryId ? query.eq('category_id', categoryId) : query.in('category_id', categoryIds);
}

async function* batches(client, owner, categoryId) {
  const ids = new Set();
  let total;
  do {
    const { data, error, count } = await owned(client, owner, categoryId, true)
      .order('id').range(ids.size, ids.size + 199);
    if (error || !Array.isArray(data) || !Number.isInteger(count)) fail('database_error');
    if ((total != null && total !== count) || (!data.length && count !== ids.size)) fail('conflict');
    total = count;
    for (const row of data) {
      verify(row, owner, categoryId);
      if (ids.has(row.id)) fail('conflict');
      ids.add(row.id);
    }
    yield data;
  } while (ids.size < total);
  if (ids.size !== total) fail('conflict');
}

function compact(row) {
  const { id, category_id, title, rating, income_amount, created_at, updated_at } = row;
  return { id, category_id, title, occurred_on: recordDate(row), amount: recordAmount(row),
    income_amount, rating, created_at, updated_at };
}

function detail(row) {
  return { ...compact(row), data: publicData(row.category_id, row.data || {}) };
}

export async function getEntries(client, owner, filters) {
  const { page, pageSize } = filters;
  const rows = [];
  // Indexed dates and totals on older movies, meetings and shared bills may
  // differ from the values shown in the journal. Filter before pagination.
  for await (const batch of batches(client, owner, filters.categoryId)) {
    const text = filters.query && new Map(batch.map(row => {
      const data = publicData(row.category_id, row.data || {});
      // Don't turn a journal title query into a search through movie synopses.
      delete data.tmdb;
      return [row, flattenSearchText({ ...row, data })];
    }));
    for (const row of filterRecords(batch, filters, text)) rows.push(compact(row));
  }
  rows.sort(newestRecordsFirst);
  const offset = (page - 1) * pageSize;
  return { data: rows.slice(offset, offset + pageSize),
    pagination: { page, page_size: pageSize, total: rows.length, has_more: offset + pageSize < rows.length } };
}

export async function getSummary(client, owner, filters) {
  const { data: settings, error } = await client.from('app_settings').select('user_id,finance_modes')
    .eq('user_id', owner).maybeSingle();
  if (error || (settings && settings.user_id !== owner)) fail('database_error');
  const total = { count: 0, expense: 0, income: 0 };
  const groups = new Map();
  for await (const batch of batches(client, owner, filters.categoryId)) {
    for (const row of filterRecords(batch, filters)) {
      const { expense, income } = getRecordFinanceValue(row, settings?.finance_modes || {});
      const id = row.category_id;
      if (!groups.has(id)) groups.set(id, {
        category_id: id, label: CATEGORY_MAP[id].label, count: 0, expense: 0, income: 0,
      });
      for (const group of [total, groups.get(id)]) {
        group.count++;
        group.expense += expense;
        group.income += income;
      }
    }
  }
  return { from: filters.dateFrom || null, to: filters.dateTo || null, ...total,
    categories: [...groups.values()].sort((a, b) => b.count - a.count || a.category_id.localeCompare(b.category_id)) };
}

async function loadEntry(client, owner, id) {
  if (!uuid.test(id)) fail('invalid_input');
  const { data, error } = await owned(client, owner).eq('id', id.toLowerCase()).maybeSingle();
  if (error) fail('database_error');
  if (!data) fail('not_found');
  verify(data, owner, null, id.toLowerCase());
  return data;
}

export async function getEntry(client, owner, id) {
  return detail(await loadEntry(client, owner, id));
}

export async function saveEntry(client, identity, body, id, tmdb) {
  requireKeys(body, id ? ['data', 'updated_at'] : ['data', 'category_id']);
  const owner = identity.user_id;
  const existing = id ? await loadEntry(client, owner, id) : null;
  const category = existing ? existing.category_id : body.category_id;
  if (!known(category) || !body.data || typeof body.data !== 'object' ||
      Array.isArray(body.data) || !Object.keys(body.data).length) fail('invalid_input');
  if (existing && (!existing.updated_at || (body.updated_at !== undefined && body.updated_at !== existing.updated_at))) fail('conflict');

  const key = existing?.id || randomUUID();
  const prepared = await prepareApiEntry(category, body.data, existing, tmdb);
  if (category === 'investment') {
    const trades = [];
    for await (const batch of batches(client, owner, 'investment')) trades.push(...batch);
    try { planInvestmentChange(trades, prepared.data, existing, key); }
    catch { fail('ledger_error'); }
  }
  const timestamp = Math.max(Date.now(), (Date.parse(existing?.updated_at) || 0) + 1);
  const patch = { ...prepared, updated_at: new Date(timestamp).toISOString() };
  const table = client.from('records');
  const query = existing
    ? table.update(patch).eq('user_id', owner).eq('id', key).eq('category_id', category).eq('updated_at', existing.updated_at)
    : table.insert({ ...patch, id: key, user_id: owner, visibility: 'private' });
  const { data, error } = await query.select(columns).maybeSingle();
  if (error?.code === '23505' || (!error && !data)) fail('conflict');
  if (error) fail('database_error');
  verify(data, owner, category, key);
  // A write-only grant cannot read an existing memo by changing another field.
  return identity.scopes.includes('read') ? detail(data) : { id: data.id, updated_at: data.updated_at };
}
