import { CATEGORY_MAP } from '../data/categoryDefinitions';
import { getInvestmentAssetKey, recordDate, validateInvestmentLedger } from '../utils/recordUtils';
import { cleanWorkoutData } from '../utils/workoutSummary';
import { isTrashed, photoPaths } from './recordStorage';
import { cleanEvent, isPersonalEvent } from '../utils/personalEvents';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MAX_PHOTO_BYTES = 50 * 1024 * 1024;
const RUNTIME_KEYS = new Set(['_clientId', 'signedUrl', 'previewUrl', 'url', 'photoUrl', 'photoUrls', 'file', 'photo', 'dataUrl']);
const POSTER_KEYS = new Set(['posterUrl', 'poster', 'tmdbPosterUrl']);
const plans = new WeakMap();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const day = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !value.startsWith('0000') && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
const timestamp = value => typeof value === 'string' && day(value.slice(0, 10)) && value[10] === 'T' && Number.isFinite(Date.parse(value));

function check(valid) {
  if (!valid) throw new Error('백업 기록 형식이 올바르지 않습니다.');
}

// Copy JSON before preview. Never trust remote image links, runtime tokens or a prototype key from a file.
function copyData(value, depth = 0) {
  check(depth < 16);
  if (Array.isArray(value)) return value.map(item => copyData(item, depth + 1));
  if (!object(value)) {
    check(typeof value !== 'number' || Number.isFinite(value));
    check(typeof value !== 'string' || !value.includes('\u0000'));
    return value;
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    check(!['__proto__', 'prototype', 'constructor', 'toString', 'valueOf'].includes(key) && !key.includes('\u0000'));
    if (RUNTIME_KEYS.has(key)) continue;
    if (POSTER_KEYS.has(key) && item && (typeof item !== 'string' || !/^https:\/\/image\.tmdb\.org\/t\/p\//i.test(item))) continue;
    result[key] = copyData(item, depth + 1);
  }
  return result;
}

const primitive = value => value == null || typeof value !== 'object';
const stringList = value => Array.isArray(value) && value.every(item => typeof item === 'string');
const lineItems = value => Array.isArray(value) && value.every(item => typeof item === 'string'
  || (object(item) && (item.name == null || typeof item.name === 'string') && Object.values(item).every(primitive)));

function validateData(category, data) {
  for (const key of ['date', 'startDate', 'endDate', 'sellDate']) {
    if (data[key] != null && data[key] !== '') check(day(data[key]));
  }
  // These legacy aliases can appear in a card or edit form even when not in its field definitions.
  for (const key of ['review', 'memo', 'tmdbTitle', 'tmdbId', 'storeName', 'product', 'productName', 'ticker']) {
    check(primitive(data[key]));
  }
  if (data.fishTypes != null) check(typeof data.fishTypes === 'string' || stringList(data.fishTypes));
  if (data.items != null) check(lineItems(data.items));
  if (data.menu != null) check(typeof data.menu === 'string' || lineItems(data.menu));
  for (const field of category.fields) {
    const value = data[field.id];
    if (value == null || value === '') continue;
    if (field.type === 'lineItems') {
      check(lineItems(value));
    } else if (['tags', 'multiChoice'].includes(field.type)) {
      check(typeof value === 'string' || stringList(value));
    } else if (field.type === 'tmdb') {
      check(typeof value === 'string' || (object(value) && typeof (value.title || value.tmdbTitle) === 'string'));
      if (object(value)) {
        for (const key of ['id', 'year', 'mediaType', 'tmdbMediaType', 'tmdbId']) check(primitive(value[key]));
        if (value.genres != null) check(stringList(value.genres));
      }
    } else if (field.type === 'dateRange') {
      check(object(value) && (!value.start || day(value.start)) && (!value.end || day(value.end)));
    } else if (field.type !== 'photos') {
      check(typeof value !== 'object');
    }
  }
  if (category.id === 'annual_leave') {
    check(data.recordType === 'grant' ? /^\d{4}$/.test(data.year) : data.recordType === 'use' && day(data.date));
  }
  if (category.id === 'investment') check(getInvestmentAssetKey(data));
  if (category.id === 'workout') {
    if (data.source === 'tcx') check(/^[a-f0-9]{64}$/.test(data.importKey));
    return cleanWorkoutData(data);
  }
  return data;
}

function importRow(raw, userId, now) {
  check(object(raw) && typeof raw.id === 'string' && UUID.test(raw.id));
  check(typeof raw.category_id === 'string' && (Object.hasOwn(CATEGORY_MAP, raw.category_id) || isPersonalEvent(raw)));
  check(day(raw.occurred_on) && typeof raw.title === 'string' && !raw.title.includes('\u0000') && object(raw.data));
  check(raw.created_at == null || timestamp(raw.created_at));
  check(raw.weather_fetched_at == null || timestamp(raw.weather_fetched_at));
  const id = raw.id.toLowerCase();
  if (isPersonalEvent(raw)) {
    const event = cleanEvent(copyData(raw.data));
    check(raw.occurred_on === event.date && !raw.amount && !raw.income_amount && !photoPaths(raw).length);
    return { id, user_id: userId, visibility: 'private', category_id: raw.category_id, title: event.title,
      occurred_on: event.date, created_at: raw.created_at ?? now, amount: 0, income_amount: 0, data: event };
  }
  const data = validateData(CATEGORY_MAP[raw.category_id], copyData(raw.data));
  check(data.photos == null || (Array.isArray(data.photos) && data.photos.length <= 3
    && data.photos.every(photo => object(photo) && typeof photo.path === 'string' && photo.path)));
  check(!data.photoPath || typeof data.photoPath === 'string');
  for (const path of photoPaths({ data })) {
    const segments = path.split('/');
    // Legacy photoPath used an owner/filename pair. An embedded file is always
    // uploaded to a new owner/record/UUID path, never to the backup's path.
    check(segments[0] === userId && (segments.length === 2 || (segments.length === 3 && segments[1] === id)));
    check(/^[a-zA-Z0-9_.-]+$/.test(segments.at(-1)) && !['.', '..'].includes(segments.at(-1)));
  }
  const row = {
    id, user_id: userId, visibility: 'private', category_id: raw.category_id, title: raw.title,
    occurred_on: raw.occurred_on, created_at: raw.created_at ?? now, data,
    weather_fetched_at: raw.weather_fetched_at ?? null,
  };
  for (const key of ['amount', 'income_amount', 'rating', 'weather_code', 'temperature_max', 'temperature_min', 'weather_latitude', 'weather_longitude']) {
    check(raw[key] == null || Number.isFinite(raw[key]));
    row[key] = raw[key] ?? (key === 'amount' || key === 'income_amount' ? 0 : null);
  }
  check(row.weather_code == null || Number.isInteger(row.weather_code));
  for (const key of ['weather_location', 'weather_label']) {
    check(raw[key] == null || typeof raw[key] === 'string');
    row[key] = raw[key] ?? null;
  }
  return row;
}

function keys(row) {
  const result = [row.id];
  if (row.category_id === 'annual_leave' && row.data?.recordType === 'grant') result.push('grant/' + row.data.year);
  if (row.category_id === 'workout' && row.data?.importKey) result.push('tcx/' + row.data.importKey);
  return result;
}

// Run twice. A newer server snapshot may remove choices from the preview, never add to it.
function selectRows(candidates, userId, allRows) {
  if (!Array.isArray(allRows) || allRows.some(row => row.user_id !== userId)) {
    throw new Error('현재 계정의 기록을 다시 불러와 주세요.');
  }
  const seen = new Set(), trash = new Set();
  const trades = new Map();
  function trackTrade(row) {
    if (row.category_id !== 'investment') return;
    const key = getInvestmentAssetKey(row.data);
    if (!trades.has(key)) trades.set(key, []);
    trades.get(key).push(row);
  }
  for (const row of allRows) {
    if (isTrashed(row)) {
      trash.add(row.id);
      if (row.data?.record) keys(row.data.record).forEach(key => trash.add(key));
    } else {
      keys(row).forEach(key => seen.add(key));
      trackTrade(row);
    }
  }
  let duplicates = 0, trashed = 0;
  const fresh = [];
  for (const row of candidates) {
    const identifiers = keys(row);
    if (identifiers.some(key => trash.has(key))) { trashed++; continue; }
    if (identifiers.some(key => seen.has(key))) { duplicates++; continue; }
    identifiers.forEach(key => seen.add(key));
    fresh.push(row);
    trackTrade(row);
  }
  const blocked = new Set();
  for (const [key, transactions] of trades) {
    try { validateInvestmentLedger(transactions); }
    catch { blocked.add(key); }
  }
  const rows = fresh.filter(row => row.category_id !== 'investment' || !blocked.has(getInvestmentAssetKey(row.data)));
  return { rows, duplicates, trashed };
}

// Decode known raster formats locally. No fetch of a URL or path supplied by the file.
function readPhotos(payload, referenced) {
  const photos = new Map();
  let bytes = 0;
  if (!payload.photosIncluded) return photos;
  for (const file of payload.photos || []) {
    if (!referenced.has(file?.path)) continue;
    check(!photos.has(file.path) && typeof file.dataUrl === 'string');
    const header = /^data:(image\/(?:jpeg|png|webp|gif));base64,/.exec(file.dataUrl);
    check(header && header[1] === file.type && file.dataUrl.length < MAX_PHOTO_BYTES * 1.4);
    let binary;
    try { binary = atob(file.dataUrl.slice(header[0].length)); }
    catch { throw new Error('백업에 손상된 사진이 있습니다. 원본 파일을 확인해주세요.'); }
    bytes += binary.length;
    if (bytes > MAX_PHOTO_BYTES) throw new Error('백업 사진은 총 50MB까지 복원할 수 있습니다.');
    check(binary.length === file.size && (
      (file.type === 'image/jpeg' && binary.startsWith('\xff\xd8\xff'))
      || (file.type === 'image/png' && binary.startsWith('\x89PNG\r\n\x1a\n'))
      || (file.type === 'image/webp' && binary.startsWith('RIFF') && binary.slice(8, 12) === 'WEBP')
      || (file.type === 'image/gif' && /^GIF8[79]a/.test(binary))
    ));
    const buffer = new Uint8Array(binary.length);
    for (let i = 0; i < buffer.length; i++) buffer[i] = binary.charCodeAt(i);
    photos.set(file.path, new Blob([buffer], { type: file.type }));
  }
  return photos;
}

export function prepareBackup(payload, userId, allRows) {
  if (!userId || payload?.exportType !== 'goodlife-journal' || payload.schemaVersion !== 2
    || !Array.isArray(payload.records) || payload.recordCount !== payload.records.length
    || (payload.photos != null && !Array.isArray(payload.photos))) {
    throw new Error('Goodlife Journal의 원본 JSON 백업 파일을 선택해주세요.');
  }
  const legacy = !Object.hasOwn(payload, 'ownerId');
  if ((!legacy && payload.ownerId !== userId) || payload.records.some(row => row?.user_id != null && row.user_id !== userId)) {
    throw new Error('다른 계정의 백업은 복원할 수 없습니다.');
  }
  const candidates = [];
  const now = new Date().toISOString();
  for (const raw of payload.records) {
    if (legacy && raw && isPersonalEvent(raw)) continue;
    try { candidates.push(importRow(raw, userId, now)); }
    catch { /* Count malformed or unsupported records as invalid below. */ }
  }
  const { rows, duplicates, trashed } = selectRows(candidates, userId, allRows);
  const referenced = new Set(rows.flatMap(photoPaths));
  const photos = readPhotos(payload, referenced);
  const plan = {
    rows: rows.map(row => ({ id: row.id, category_id: row.category_id, occurred_on: recordDate(row), title: row.title })),
    total: payload.recordCount, duplicates, trashed, legacy,
    invalid: payload.recordCount - duplicates - trashed - rows.length,
    photoCount: photos.size, missingPhotos: referenced.size - photos.size,
  };
  plans.set(plan, { userId, rows, photos });
  return plan;
}

async function uploadPhotos(client, row, photos, uploaded, ensureCurrent) {
  const paths = new Map();
  for (const original of photoPaths(row)) {
    const blob = photos.get(original);
    if (!blob) continue;
    ensureCurrent();
    const path = row.user_id + '/' + row.id + '/' + crypto.randomUUID() + '.' + blob.type.split('/')[1];
    const result = await client.storage.from('record-photos').upload(path, blob, { upsert: false, contentType: blob.type });
    if (result.error) throw new Error('사진을 복원하지 못했습니다. 기록은 추가되지 않았습니다.');
    uploaded.push(path);
    paths.set(original, path);
  }
  const data = { ...row.data };
  if (data.photoPath) data.photoPath = paths.get(data.photoPath) || null;
  if (data.photos) data.photos = data.photos.filter(photo => paths.has(photo.path)).map(photo => ({ ...photo, path: paths.get(photo.path) }));
  return { ...row, data };
}

export async function restoreBackup(client, userId, plan, freshRows, isCurrent, snapshot) {
  const source = plans.get(plan);
  if (!source || source.userId !== userId || source.busy) throw new Error('현재 계정에서 백업을 다시 확인해주세요.');
  const ensureCurrent = () => {
    if (!isCurrent()) throw new Error('계정이 변경되어 복원을 중단했습니다.');
  };
  ensureCurrent();
  const { rows } = selectRows(source.rows, userId, freshRows);
  if (!rows.length) return { restored: 0, skipped: source.rows.length };
  source.busy = true;
  const uploaded = [];
  let safeToRemove = true;
  try {
    const batch = [];
    for (const row of rows) {
      batch.push(await uploadPhotos(client, row, source.photos, uploaded, ensureCurrent));
    }
    ensureCurrent();
    if (uploaded.length && snapshot) {
      // A long upload may span other writes. Recheck grants, imported workouts,
      // trash and investment balances immediately before the atomic insert.
      const latest = await snapshot();
      ensureCurrent();
      if (selectRows(rows, userId, latest).rows.length !== rows.length) {
        throw new Error('사진을 준비하는 동안 기록이 변경되었습니다. 백업을 다시 열어 확인해주세요.');
      }
    }
    // One INSERT transaction. A duplicate arriving after the preview cancels the batch.
    // If the connection drops after sending, the rows may already point to these files.
    safeToRemove = false;
    const { error } = await client.from('records').insert(batch);
    if (error) {
      safeToRemove = /^(22|23|42)[0-9A-Z]{3}$/.test(error.code || '') || /^PGRST\d+$/.test(error.code || '');
      throw new Error(error.code === '23505'
        ? '이미 저장된 기록이 있습니다. 백업을 다시 열어 중복을 확인해주세요.'
        : '복원 결과를 확인할 수 없습니다. 목록을 새로 불러온 뒤 다시 확인해주세요.');
    }
    plans.delete(plan);
    ensureCurrent();
    return { restored: rows.length, skipped: source.rows.length - rows.length };
  } catch (error) {
    if (safeToRemove && uploaded.length && isCurrent()) {
      try { await client.storage.from('record-photos').remove(uploaded); }
      catch { /* Never touch photos other than this attempt's own new uploads. */ }
    }
    throw error;
  } finally {
    source.busy = false;
  }
}
