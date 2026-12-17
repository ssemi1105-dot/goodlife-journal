import { CATEGORY_MAP } from '../data/categoryDefinitions.js';
import { cleanWorkoutData } from '../utils/workoutSummary.js';
import { calcLineItemAmount, deliveryPayment, deriveRecordColumns, diningPayment, getInvestmentAssetKey, getMeetingName, getSalaryNet, isMovieRecord, newestRecordsFirst, normalizeLineItem, recordDate, todayIso, toNumber, validateInvestmentLedger } from '../utils/recordUtils.js';
import { travelPayment } from '../utils/travelCosts.js';
import { EVENT_CATEGORY, cleanEvent, isPersonalEvent } from '../utils/personalEvents.js';

const uploadIds = new WeakMap();
export const TRASH_CATEGORY = '__trash';
export const isTrashed = row => row.category_id === TRASH_CATEGORY;
const isFile = (value) => typeof File !== 'undefined' && value instanceof File;

export function cleanRecordData(categoryId, formData) {
  if (categoryId === EVENT_CATEGORY) return cleanEvent(formData);
  if (categoryId === 'workout') return cleanWorkoutData(formData);
  const data = { ...formData };
  delete data.photo;
  delete data.weather;
  const fields = CATEGORY_MAP[categoryId]?.fields || [];
  for (const [key, value] of Object.entries(data)) {
    if (!Array.isArray(value)) continue;
    const field = fields.find((item) => item.id === key);
    data[key] = value.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const { _clientId, file, previewUrl, signedUrl, url, tooLarge, ...rest } = item;
      if (field?.type !== 'lineItems') return rest;
      const normalized = normalizeLineItem(rest, field.quantityMode);
      const amount = calcLineItemAmount(normalized);
      return { ...normalized, name: String(rest.name || '').trim(),
        unitPrice: field.quantityMode ? toNumber(normalized.unitPrice) : null,
        quantity: field.quantityMode ? toNumber(normalized.quantity) : null,
        discountAmount: field.discountMode ? toNumber(rest.discountAmount) : 0,
        amount, price: amount };
    }).filter((item) => {
      if (!item || typeof item !== 'object') return Boolean(item);
      if (key === 'photos') return Boolean(item.path);
      return field?.type !== 'lineItems' || Boolean(item.name || item.amount || (field.quantityMode && item.unitPrice));
    });
  }
  if (categoryId === 'salary') data.netAmount = getSalaryNet(data);
  if (categoryId === 'shopping' && data.discountAmount != null && Array.isArray(data.productItems)) {
    // A user may correct a discount or remove a product after recognition.
    data.discountAmount = data.productItems.reduce((sum, item) => sum + toNumber(item?.discountAmount), 0);
  }
  if (categoryId === 'overseasTravel') Object.assign(data, travelPayment(data));
  if (categoryId === 'dining') {
    data.diningTotal = diningPayment(formData).diningTotal;
    if (data.payRelation !== '더치페이') delete data.peopleCount;
    if (data.payRelation !== '더치페이' || data.diningShare == null || data.diningShare === '') delete data.diningShare;
    else data.diningShare = toNumber(data.diningShare);
  }
  if (categoryId === 'delivery') Object.assign(data, deliveryPayment(data));
  if (categoryId === 'hospital') data.netMedicalCost = Math.max(0, toNumber(data.medicalCost ?? data.amount) - toNumber(data.insuranceRefund));
  const tmdb = data.title && typeof data.title === 'object' ? data.title : null;
  if (tmdb) Object.assign(data, {
    tmdbId: tmdb.id || tmdb.tmdbId || null,
    tmdbTitle: tmdb.title || tmdb.tmdbTitle || '',
    tmdbMediaType: tmdb.mediaType || tmdb.tmdbMediaType || '',
    tmdbPosterPath: tmdb.posterPath || tmdb.tmdbPosterPath || '',
    tmdbPosterUrl: tmdb.posterUrl || tmdb.poster || tmdb.tmdbPosterUrl || '',
  });
  if (categoryId === 'video' && isMovieRecord(data)) {
    const day = data.date || data.startDate || data.endDate || todayIso();
    Object.assign(data, { date: day, startDate: day, endDate: day, mediaType: '영화', watchStatus: data.watchStatus || '시청완료' });
    delete data.watchPeriod;
    delete data.episodeStart;
    delete data.episodeEnd;
  }
  return data;
}

export function photoPaths(record) {
  const { photoPath, photos } = record?.data || {};
  const paths = [photoPath, ...(Array.isArray(photos) ? photos.map(photo => photo?.path) : [])];
  return [...new Set(paths.filter(path => typeof path === 'string' && path))];
}

export async function fetchAllRecords(client, userId, { onFirstPage, isCurrent } = {}) {
  if (!userId) throw new Error('로그인 후 다시 시도해주세요.');
  const records = [];
  const ids = new Set();
  const cutoff = new Date().toISOString();
  let total = null;
  while (total === null || records.length < total) {
    const firstPage = total === null && Boolean(onFirstPage);
    const size = firstPage ? 40 : 500;
    const { data, count, error } = await client.from('records').select('*', { count: 'exact' })
      .eq('user_id', userId).lte('created_at', cutoff)
      .order('occurred_on', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(records.length, records.length + size - 1);
    if (isCurrent && !isCurrent()) throw new Error('기록 조회가 중단되었습니다.');
    if (error) throw error;
    if (!Number.isInteger(count) || (total !== null && total !== count)) throw new Error('기록 목록이 변경되었습니다. 다시 불러와 주세요.');
    total = count;
    if (total === 0 && !data?.length) break;
    if (!data?.length) throw new Error('전체 기록을 불러오지 못했습니다. 다시 시도해주세요.');
    for (const record of data) {
      if (record.user_id !== userId || ids.has(record.id)) throw new Error('기록 목록 확인에 실패했습니다. 다시 시도해주세요.');
      ids.add(record.id);
      records.push(record);
    }
    if (firstPage && records.length < total) onFirstPage([...records].sort(newestRecordsFirst));
  }
  if (records.length !== total) throw new Error('전체 기록 건수가 일치하지 않습니다.');
  return records.sort(newestRecordsFirst);
}

function recordConflict(message) {
  return Object.assign(new Error(message), { code: 'RECORD_CONFLICT' });
}

function requireRevision(record) {
  if (!record.id || !record.updated_at) throw recordConflict('기록의 변경 시각을 확인할 수 없습니다. 목록을 다시 불러온 뒤 시도해주세요.');
}

async function cleanupPhotos(client, userId, recordId, paths) {
  const owned = paths.filter(path => path.startsWith(`${userId}/${recordId}/`));
  if (!owned.length) return;
  try {
    const { error } = await client.storage.from('record-photos').remove(owned);
    if (error) console.warn('[photos] cleanup pending:', error.message);
  } catch (error) {
    console.warn('[photos] cleanup pending:', error.message);
  }
}

// JSONB may reorder object keys. Array order, amounts and photo paths are significant.
function comparableData(data) {
  return JSON.stringify(data, (_, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
}

export async function persistRecord(client, { userId, recordId, categoryId, formData, existingRecord, weatherColumns }) {
  if (!userId || !recordId) throw new Error('로그인 정보 또는 기록 ID가 없습니다.');
  if (categoryId === TRASH_CATEGORY) throw new Error('휴지통에 직접 저장할 수 없습니다.');
  const creating = !existingRecord;
  if (creating) {
    const previous = await client.from('records').select('*').eq('id', recordId).eq('user_id', userId).maybeSingle();
    if (previous.error) throw previous.error;
    existingRecord = previous.data;
  }
  if (existingRecord && existingRecord.user_id !== userId) throw new Error('다른 사용자의 기록은 수정할 수 없습니다.');
  if (existingRecord && existingRecord.id !== recordId) throw recordConflict('저장 대상이 달라졌습니다. 다시 열어주세요.');
  if (existingRecord && isTrashed(existingRecord)) throw recordConflict('휴지통에 있는 기록입니다. 설정의 내 데이터에서 먼저 복구해주세요.');
  if (existingRecord && isPersonalEvent(existingRecord) !== (categoryId === EVENT_CATEGORY)) {
    throw recordConflict('일정과 생활 기록을 바꿔 저장할 수 없습니다.');
  }
  if (existingRecord) requireRevision(existingRecord);
  const replay = creating && existingRecord;
  const uploadedPaths = [];
  const oldPaths = photoPaths(existingRecord);
  const data = cleanRecordData(categoryId, formData);
  if (categoryId === 'meeting') {
    const meeting = { category_id: categoryId, data, occurred_on: existingRecord?.occurred_on, title: existingRecord?.title };
    data.date = recordDate(meeting);
    if (!data.date) throw new Error('모임 날짜를 확인해주세요.');
    data.meetingName = getMeetingName(meeting);
  }
  async function upload(file) {
    if (!uploadIds.has(file)) uploadIds.set(file, crypto.randomUUID());
    const path = `${userId}/${recordId}/${uploadIds.get(file)}-${file.name.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;
    if (replay) return path;
    const { error } = await client.storage.from('record-photos').upload(path, file, { upsert: true, contentType: file.type, cacheControl: '3600' });
    if (error) throw error;
    uploadedPaths.push(path);
    return path;
  }
  // Finish uploads before writing a record. A retry reuses the same record and file IDs.
  try {
    if (categoryId !== 'workout' && categoryId !== EVENT_CATEGORY) {
      data.photoPath = isFile(formData.photo) ? await upload(formData.photo) : formData.photoPath || existingRecord?.data?.photoPath || null;
      data.photos = [];
      for (const photo of (formData.photos ?? existingRecord?.data?.photos ?? []).slice(0, 3)) {
        if (isFile(photo.file)) {
          data.photos.push({ path: await upload(photo.file), width: photo.width || null, height: photo.height || null, size: photo.file.size, type: photo.file.type });
        } else if (photo.path) {
          const { signedUrl, url, previewUrl, file, tooLarge, ...stored } = photo;
          if (!photo.path.startsWith(`${userId}/`)) throw new Error('사진 소유자를 확인하지 못했습니다.');
          data.photos.push(stored);
        }
      }
    }
  } catch (error) {
    await cleanupPhotos(client, userId, recordId, uploadedPaths.filter((path) => !oldPaths.includes(path)));
    throw error;
  }
  // Another tab may have saved this new draft, then edited its record. A retry
  // may acknowledge an identical insert but cannot silently become an edit.
  if (replay) {
    if (existingRecord.category_id === categoryId && comparableData(existingRecord.data) === comparableData(data)) return existingRecord;
    throw recordConflict('같은 임시저장본으로 이미 작성한 기록이 있습니다. 입력 내용은 남아 있습니다. 목록에서 저장된 기록을 확인해주세요.');
  }
  const revision = Math.max(Date.now(), (Date.parse(existingRecord?.updated_at) || 0) + 1);
  const payload = { category_id: categoryId, ...deriveRecordColumns(categoryId, data), ...weatherColumns, data, updated_at: new Date(revision).toISOString() };
  if (categoryId === EVENT_CATEGORY) payload.visibility = 'private';
  let query;
  if (existingRecord) {
    query = client.from('records').update(payload).eq('id', recordId).eq('user_id', userId)
      .eq('updated_at', existingRecord.updated_at);
  } else {
    // A concurrent insert, including a restoration, must never be overwritten.
    query = client.from('records').insert({ ...payload, id: recordId, user_id: userId });
  }
  const result = await query.select().single();
  // Do not remove uploads after an ambiguous network failure: the DB write may have succeeded.
  if (result.error) {
    if (['PGRST116', '23505'].includes(result.error.code)) throw recordConflict('다른 화면에서 변경되거나 삭제된 기록입니다. 입력 내용은 이 화면에 남아 있습니다. 필요한 내용을 복사한 뒤 목록에서 최신 기록을 확인해주세요.');
    throw result.error;
  }
  const nextPaths = photoPaths(result.data);
  await cleanupPhotos(client, userId, recordId, oldPaths.filter((path) => !nextPaths.includes(path)));
  return result.data;
}

function checkOwner(userId, record) {
  if (!userId || record?.user_id !== userId) throw new Error('기록 소유자를 확인하지 못했습니다.');
  requireRevision(record);
}

// One conditional update keeps the original ID and all private storage objects.
// Fields used for stats and video comparison are masked while a row is in trash.
async function changeCategory(client, record, patch) {
  const updated_at = new Date(Math.max(Date.now(), (Date.parse(record.updated_at) || 0) + 1)).toISOString();
  const { data, error } = await client.from('records').update({ ...patch, updated_at })
    .eq('id', record.id).eq('user_id', record.user_id).eq('updated_at', record.updated_at)
    .eq('category_id', record.category_id).select().single();
  if (error && error.code !== 'PGRST116') throw error;
  if (!data || data.id !== record.id || data.user_id !== record.user_id || data.category_id !== patch.category_id) {
    throw recordConflict('다른 화면에서 변경된 기록입니다. 목록을 다시 불러옵니다.');
  }
  return data;
}

export async function moveToTrash(client, userId, record) {
  checkOwner(userId, record);
  if (isTrashed(record)) throw recordConflict('이미 휴지통에 있는 기록입니다.');
  const { id, category_id, title, amount, income_amount, rating, occurred_on, created_at } = record;
  const data = { ...record.data };
  // The in-memory record has temporary preview URLs that must never be persisted.
  if (Array.isArray(data.photos)) {
    data.photos = data.photos.filter(photo => photo?.path).map(({ signedUrl, previewUrl, url, file, ...stored }) => stored);
  }
  return changeCategory(client, record, {
    category_id: TRASH_CATEGORY, visibility: 'private', title: '', amount: 0, income_amount: 0, rating: null,
    data: { record: { id, category_id, title, amount, income_amount, rating, occurred_on, created_at, data } },
  });
}

export async function restoreFromTrash(client, userId, record, activeRows) {
  checkOwner(userId, record);
  const original = record.data?.record;
  if (!isTrashed(record) || original?.id !== record.id || !(Object.hasOwn(CATEGORY_MAP, original.category_id) || isPersonalEvent(original))
    || !original.data || photoPaths(original).some(path => !path.startsWith(userId + '/'))) {
    throw new Error('휴지통 기록의 원본을 확인하지 못했습니다.');
  }
  const { category_id, title, amount, income_amount, rating, data } = original;
  if (isPersonalEvent(original)) {
    const event = cleanEvent(data);
    return changeCategory(client, record, { category_id, title: event.title, occurred_on: event.date,
      amount: 0, income_amount: 0, rating: null, visibility: 'private', data: event });
  }
  if (category_id === 'annual_leave' && data.recordType === 'grant' && activeRows.some(row =>
    row.category_id === category_id && row.data?.recordType === 'grant' && String(row.data.year) === String(data.year))) {
    throw new Error('해당 연도에 이미 연차 지급 기록이 있습니다. 기존 기록을 먼저 확인해주세요.');
  }
  if (category_id === 'workout' && data.importKey && activeRows.some(row => row.category_id === 'workout' && row.data?.importKey === data.importKey)) {
    throw new Error('이미 가져온 운동 기록입니다.');
  }
  if (category_id === 'investment') {
    validateInvestmentLedger([...activeRows, original], new Set([getInvestmentAssetKey(data)]));
  }
  return changeCategory(client, record, { category_id, title, amount, income_amount, rating, data });
}

export async function removeRecord(client, userId, record) {
  checkOwner(userId, record);
  if (!isTrashed(record)) throw new Error('휴지통에 있는 기록만 영구 삭제할 수 있습니다.');
  const { data, error } = await client.from('records').delete()
    .eq('id', record.id).eq('user_id', userId).eq('updated_at', record.updated_at)
    .eq('category_id', TRASH_CATEGORY)
    .select('id, data');
  if (error) throw error;
  if (data?.[0]?.id !== record.id) throw recordConflict('다른 화면에서 변경되거나 이미 삭제되어 삭제를 중단했습니다. 최신 목록을 다시 불러옵니다.');
  // Only delete files from the row actually removed by the conditional delete.
  await cleanupPhotos(client, userId, record.id, photoPaths(data[0].data?.record));
}
