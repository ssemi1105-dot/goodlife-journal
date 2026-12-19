import { CATEGORIES } from '../../src/data/categoryDefinitions.js';
import { cleanRecordData } from '../../src/services/recordStorage.js';
import { validDate, monthLength } from '../../src/utils/isoDate.js';
import {
  calcInvestment, calcKpass, calcSoldInvestment, deliveryPayment, deriveRecordColumns, diningPayment,
  getInvestmentRecordType, isMovieRecord, toNumber,
} from '../../src/utils/recordUtils.js';
import { travelCosts } from '../../src/utils/travelCosts.js';
import { tmdbPosterUrl, tmdbVideoDefaults } from '../../supabase/functions/_shared/tmdb.mjs';

const fail = message => { throw Object.assign(new Error(message), { code: 'invalid_input' }); };
const object = value => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const has = (obj, key) => Object.hasOwn(obj, key);
const empty = value => value == null || value === '';
const maxTotal = Number.MAX_SAFE_INTEGER;
const modes = ['auto', 'manual'];

// These controls are rendered separately from the category's field list in RecordModal.
const extraFields = {
  dining: [
    { id: 'diningTotal', label: '메뉴 내역이 없는 식사 총액', type: 'money' },
    { id: 'diningShare', label: '더치페이 내 부담금', type: 'money' },
  ],
  delivery: [{ id: 'deliveryTotalMode', label: '배달 결제 금액 입력 방식', type: 'choice', options: modes }],
  overseasTravel: [
    { id: 'exchangeRate', label: '현지 통화 1단위당 원화 환율', type: 'number', min: 0.000001, step: 0.000001 },
    { id: 'travelTotalMode', label: '원화 총비용 입력 방식', type: 'choice', options: modes },
  ],
  kpass: [
    { id: 'netCost', label: '실제 부담금', type: 'money', readOnly: true },
    { id: 'refundRate', label: '환급률', type: 'number', readOnly: true },
  ],
};
const conditional = {
  'annual_leave.year': { recordType: 'grant' }, 'annual_leave.grantDays': { recordType: 'grant' },
  'annual_leave.date': { recordType: 'use' }, 'annual_leave.days': { recordType: 'use' },
  'dining.peopleCount': { payRelation: '더치페이' },
  'investment.quantity': { recordType: 'buy' }, 'investment.avgBuyPrice': { recordType: 'buy' },
  'investment.soldQuantity': { recordType: 'sell' }, 'investment.sellPrice': { recordType: 'sell' },
};

function describe(category, field) {
  const { id, type } = field;
  const requiredWhen = conditional[category + '.' + id];
  const result = {
    ...field, required: Boolean(field.required && !requiredWhen),
    readOnly: Boolean(field.readOnly || type === 'photos' || id === 'netMedicalCost'),
    ...(requiredWhen && { requiredWhen }),
  };
  if (!result.readOnly && ['money', 'number', 'rating'].includes(type)) {
    result.min ??= 0;
    result.max ??= type === 'rating' ? 5 : category === 'workout' ? 1e9 : 1e12;
    result.step ??= type === 'rating' ? 0.5 : id === 'interestRate' ? 0.0001 : 1;
  }
  if (['text', 'duration', 'textarea', 'tmdb'].includes(type)) {
    result.maxLength = type === 'textarea' ? 4000 : id === 'activityName' ? 100 : 256;
  }
  if (['tags', 'multiChoice', 'lineItems'].includes(type)) result.maxItems = 100;
  if (type === 'dateRange') {
    result.fields = [
      { id: 'start', label: '시작일', type: 'date', required: true },
      { id: 'end', label: '종료일', type: 'date' },
    ];
  }
  if (type === 'lineItems') {
    result.fields = [
      { id: 'name', label: field.nameLabel, type: 'text' },
      { id: 'amount', label: field.amountLabel || '항목 금액', type: 'money', step: id === 'localExpenses' ? 0.000001 : 1 },
      ...(field.quantityMode ? [
        { id: 'unitPrice', label: field.unitPriceLabel, type: 'money', step: 0.0001 },
        { id: 'quantity', label: field.quantityLabel, type: 'number', max: 1e6 },
      ] : []),
      ...(field.discountMode ? [{ id: 'discountAmount', label: field.discountLabel, type: 'money' }] : []),
      ...(field.itemRating ? [{ id: 'rating', label: '평점', type: 'rating' }] : []),
    ].map(item => describe(category, item));
  }
  return result;
}

const templates = new Map(CATEGORIES.map(({ id, label, titleField, amountField, incomeField, fields }) => {
  const definitions = [...fields, ...(extraFields[id] || [])].map(field => describe(id, field));
  const data = Object.fromEntries(definitions.filter(field => field.required).map(field => [field.id, null]));
  return [id, { id, label, titleField, amountField, incomeField, fields: definitions, template: { category_id: id, data } }];
}));

const tmdbInputs = [
  { id: 'tmdbId', label: 'TMDB 작품 ID', type: 'number', min: 1, max: 2147483647, step: 1, requires: ['tmdbMediaType'] },
  { id: 'tmdbMediaType', label: 'TMDB 작품 유형', type: 'choice', options: ['movie', 'tv'], requires: ['tmdbId'] },
  { id: 'tmdbAutoSearch', label: '작품명으로 자동 검색', type: 'boolean', default: false },
];

export function categoryTemplates() {
  const result = structuredClone([...templates.values()]);
  for (const { fields } of result) {
    const title = fields.find(field => field.type === 'tmdb');
    if (!title) continue;
    title.optionalWith = ['tmdbId', 'tmdbMediaType'];
    fields.push(...structuredClone(tmdbInputs).map(field => ({
      ...field, inputOnly: true, required: false, readOnly: false,
    })));
  }
  return result;
}

// Use the same allowlist in both directions. In particular, never return complete
// photo, TMDB, imported TCX, legacy metadata or line-item objects to an agent.
const scalar = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);
function project(fields, data) {
  const output = {};
  if (!object(data)) return output;
  for (const { id, type, fields: nested } of fields) {
    if (type === 'photos') continue;
    let value = data[id];
    // Older forms stored periods as separate columns and prices as "price".
    if (type === 'dateRange' && !value?.start && validDate(data.startDate)) {
      value = { start: data.startDate, end: data.endDate };
    }
    if (value === undefined) continue;
    if (type === 'tmdb' && object(value)) {
      // Preserve the v1 string title. Only project known public TMDB fields
      // and reconstruct the image URL rather than trusting a stored URL.
      const { id, mediaType, year, genres, posterPath, overview } = value;
      const title = value.title ?? value.tmdbTitle;
      if (Number.isSafeInteger(id) && id > 0 && ['movie', 'tv'].includes(mediaType) && typeof title === 'string') {
        output.tmdb = {
          id, mediaType, title, year: typeof year === 'string' && /^\d{4}$/.test(year) ? year : '',
          posterUrl: tmdbPosterUrl(posterPath),
          genres: Array.isArray(genres) ? genres.filter(g => typeof g === 'string') : [],
          overview: typeof overview === 'string' ? overview : '',
        };
      }
      value = title;
    }
    if (type === 'lineItems' && Array.isArray(value)) {
      output[id] = value.map(item => {
        if (typeof item === 'string') return { name: item };
        if (typeof item === 'number') return { amount: item };
        if (object(item) && item.amount == null && item.price != null) return project(nested, { ...item, amount: item.price });
        return project(nested, item);
      });
    } else if (type === 'dateRange' && object(value)) output[id] = project(nested, value);
    else if (['tags', 'multiChoice'].includes(type) && Array.isArray(value)) output[id] = value.filter(item => typeof item === 'string');
    else if (scalar(value)) output[id] = value;
  }
  return output;
}
export function publicData(categoryId, data) {
  return project(templates.get(categoryId)?.fields || [], data);
}

function parseField(field, value) {
  const invalid = () => fail(field.label + ' 입력값을 확인해 주세요.');
  if (value === null && !field.required) return field.maxItems ? [] : null;
  switch (field.type) {
    case 'date':
      if (!validDate(value)) invalid();
      break;
    case 'time':
      if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) invalid();
      break;
    case 'money': case 'number': case 'rating': {
      if (!Number.isFinite(value) || value < field.min || value > field.max) invalid();
      const scale = 1 / field.step;
      if (Math.round(value * scale) / scale !== value) invalid();
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') invalid();
      break;
    case 'choice': case 'moodChoice':
      if (!field.options.some(option => (option.value ?? option) === value)) invalid();
      break;
    case 'tags': case 'multiChoice': {
      if (!Array.isArray(value) || value.length > field.maxItems) invalid();
      const item = { ...field, type: field.options ? 'choice' : 'text', required: true, maxLength: 100 };
      value = value.map(tag => parseField(item, tag));
      if (new Set(value).size !== value.length) invalid();
      break;
    }
    case 'dateRange':
      value = parseFields(field.fields, value);
      if (!value.start || (value.end && value.end < value.start)) invalid();
      break;
    case 'lineItems':
      if (!Array.isArray(value) || value.length > field.maxItems) invalid();
      return value.map(input => {
        const item = parseFields(field.fields, input);
        if (!item.name && !item.amount && !item.unitPrice) invalid();
        if (item.amount != null && item.unitPrice != null) invalid();
        if (item.quantity === 0 && item.amount) invalid();
        if (item.discountAmount && (item.unitPrice == null || item.discountAmount > item.unitPrice * (item.quantity ?? 1))) invalid();
        return item;
      });
    case 'text': case 'duration': case 'textarea': case 'tmdb':
      if (typeof value !== 'string' || value.length > field.maxLength || !value.trim()
        || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/u.test(value)) invalid();
      value = value.trim();
      if (field.id === 'yearMonth' && !monthLength(value)) invalid();
      if (field.id === 'year' && !monthLength(value + '-01')) invalid();
      break;
    default: invalid();
  }
  return value;
}

function parseFields(fields, input) {
  if (!object(input) || !Object.keys(input).length) fail('기록에 입력할 항목이 필요합니다.');
  const patch = {};
  for (const [key, value] of Object.entries(input)) {
    const field = fields.find(f => f.id === key);
    if (!field || field.readOnly) fail('지원하지 않거나 변경할 수 없는 항목입니다.');
    patch[key] = parseField(field, value);
  }
  return patch;
}

function prepareInvestment(form, patch, touch) {
  const kind = getInvestmentRecordType(form);
  if (!form.assetName && !form.symbol && !form.ticker) fail('종목명 또는 종목코드를 입력해 주세요.');
  const common = ['date', 'recordType', 'market', 'investmentType', 'assetName', 'symbol', 'memo', 'rating'];
  const byType = {
    buy: ['avgBuyPrice', 'quantity', 'currentPrice'],
    sell: ['avgBuyPrice', 'soldQuantity', 'sellPrice', 'sellDate', 'feeTax'],
    watch: ['currentPrice', 'targetPrice'],
  };
  const allowed = [...common, ...byType[kind]];
  if (Object.keys(patch).some(key => !allowed.includes(key))) fail('거래 종류에 맞는 항목을 입력해 주세요.');
  // Discard stale calculated fields before running the same ledger math as the editor.
  for (const { id } of templates.get('investment').fields) {
    if (!allowed.includes(id)) {
      delete form[id];
      touch(id);
    }
  }
  form.market ||= 'KR';
  form.recordType = kind;
  touch('market', 'recordType');
  if (form.currentPrice === 0) fail('현재가는 0보다 크게 입력해 주세요.');
  if (kind === 'buy') {
    const result = calcInvestment(form);
    if (result.avgBuyPrice <= 0 || result.quantity <= 0) fail('매수 단가와 수량은 0보다 커야 합니다.');
    form.buyAmount = result.buyTotal;
    form.currentAmount = result.currentPrice ? result.currentTotal : null;
    form.profitLoss = result.currentPrice ? result.profit : null;
    form.profitLossRate = result.currentPrice ? result.rate : null;
  }
  if (kind === 'sell') {
    if (patch.date && patch.sellDate && patch.date !== patch.sellDate) fail('매도 날짜를 확인해 주세요.');
    form.date = form.sellDate = patch.sellDate || patch.date || form.sellDate || form.date;
    touch('date', 'sellDate');
    const result = calcSoldInvestment(form);
    if (result.sellPrice <= 0 || result.soldQuantity <= 0) fail('매도 단가와 수량은 0보다 커야 합니다.');
    form.buyAmount = result.buyTotal;
    form.sellAmount = result.sellTotal;
    form.realizedProfit = result.profit;
    form.realizedProfitRate = result.buyTotal ? result.rate : null;
  }
  if ([form.buyAmount, form.currentAmount, form.sellAmount].some(value => value > maxTotal)) fail('거래 금액이 너무 큽니다.');
}

function prepareRange(field, form, patch, old, touch) {
  const range = field.id;
  if (has(patch, range)) {
    form.startDate = patch[range]?.start || form.date;
    form.endDate = patch[range]?.end || '';
    touch('startDate', 'endDate');
  } else if (patch.date && old.startDate === old.date && !old.endDate) {
    form.startDate = form.date;
    form[range] = { start: form.date, end: '' };
    touch(range, 'startDate');
  }
}

function prepareTotals(categoryId, form, patch, existing, touch) {
  if (categoryId === 'dining') {
    if (has(patch, 'menuItems') && !has(patch, 'diningTotal')) {
      delete form.diningTotal;
      delete form.amount;
    } else if (has(patch, 'diningTotal') && form.menuItems?.length) {
      fail('식사 총액과 메뉴별 금액은 한 가지 방식으로 입력해 주세요.');
    } else if (existing && !has(patch, 'diningTotal') && !diningPayment(form).diningTotal) {
      // Old records may only have menu names and a saved total. Keep both.
      form.diningTotal = diningPayment(existing.data, existing.amount).diningTotal;
      delete form.menuItems;
    }
    if (form.payRelation !== '더치페이' && (patch.diningShare != null || patch.peopleCount != null)) {
      fail('내 부담금과 인원수는 더치페이에서만 입력할 수 있습니다.');
    }
    const { personalAmount, diningTotal } = diningPayment(form);
    if (personalAmount > diningTotal || diningTotal > maxTotal) fail('식사 총액과 내 부담금을 확인해 주세요.');
    touch('diningTotal', 'diningShare', 'peopleCount');
  }
  if (categoryId === 'delivery' || categoryId === 'overseasTravel') {
    const delivery = categoryId === 'delivery';
    const mode = delivery ? 'deliveryTotalMode' : 'travelTotalMode';
    const total = delivery ? 'totalAmount' : 'krwAmount';
    if (patch[mode] === 'auto' && patch[total] != null) fail('자동 계산 시 직접 입력한 총액을 사용할 수 없습니다.');
    if (has(patch, total)) form[mode] = patch[total] == null ? 'auto' : 'manual';
    if (patch[mode] === 'manual' && empty(form[total])) fail('결제 총액을 입력해 주세요.');
    if (!form[mode] && existing) {
      const saved = delivery ? deliveryPayment(existing.data, existing.amount) : travelCosts(existing.data, existing.amount);
      form[mode] = saved[mode];
      form[total] = saved[total];
    }
    if (!delivery) {
      if (has(patch, 'currency') && patch.currency !== existing?.data?.currency && !has(patch, 'exchangeRate')) {
        delete form.exchangeRate;
      }
      touch('currency', 'exchangeRate');
    }
    touch(mode, total);
  }
  if (categoryId === 'hospital') touch('netMedicalCost');
  if (categoryId === 'salary') {
    if (!form.salaryBasis) form.salaryBasis = empty(form.netAmount) ? '세전' : '세후';
    if (form.salaryBasis === '세전' && has(patch, 'netAmount')) fail('세전 기준에서는 세후 금액이 자동 계산됩니다.');
    if (form.salaryBasis === '세후' && (has(patch, 'grossAmount') || has(patch, 'tax'))) fail('세전 기준을 선택해 주세요.');
    touch('netAmount', 'salaryBasis');
  }
  if (categoryId === 'kpass') {
    const { netCost, refundRate } = calcKpass(form);
    Object.assign(form, { netCost, refundRate });
    touch('netCost', 'refundRate');
  }
  if (categoryId === 'shopping') touch('discountAmount');
}

// Operate on data only. The handler supplies the authenticated owner, private
// visibility, revision and record ID. A PATCH never accepts these as user data.
export function prepareEntry(categoryId, dataPatch, existing = null) {
  const category = templates.get(categoryId);
  if (!category || (existing && existing.category_id !== categoryId)) fail('카테고리를 확인해 주세요.');
  return prepareParsed(category, parseFields(category.fields, dataPatch), existing);
}

// Keep transport-only controls outside the writable field list. Only a
// successfully resolved server result can become an object-valued title.
export async function prepareApiEntry(categoryId, dataPatch, existing, tmdb) {
  if (!tmdbInputs.some(({ id }) => has(dataPatch, id))) return prepareEntry(categoryId, dataPatch, existing);
  const category = templates.get(categoryId);
  const field = category?.fields.find(f => f.type === 'tmdb');
  if (!field || (existing && existing.category_id !== categoryId)) fail('이 분류는 TMDB 연결을 지원하지 않습니다.');
  const { tmdbId, tmdbMediaType, tmdbAutoSearch, ...input } = dataPatch;
  // A client may start with the template's null title placeholder.
  if ((tmdbId !== undefined || tmdbMediaType !== undefined) &&
      (input[field.id] == null || (typeof input[field.id] === 'string' && !input[field.id].trim()))) {
    delete input[field.id];
  }
  if (categoryId === 'video' && (tmdbId !== undefined || tmdbAutoSearch === true) && input.mediaType === '') {
    input.mediaType = null;
  }
  const patch = Object.keys(input).length ? parseFields(category.fields, input) : {};
  const selected = await tmdb.resolve({ tmdbId, tmdbMediaType, tmdbAutoSearch }, patch[field.id]);
  if (selected) patch[field.id] = selected;
  if (!Object.keys(patch).length) fail('기록에 입력할 항목이 필요합니다.');
  return prepareParsed(category, patch, existing);
}

function prepareParsed(category, patch, existing) {
  const { id: categoryId, fields } = category;
  const old = existing?.data || {};
  const form = { ...old, ...patch };
  const changed = (...keys) => !existing || keys.some(key => has(patch, key));
  const touched = new Set(Object.keys(patch));
  const touch = (...keys) => keys.forEach(key => touched.add(key));

  for (const { id, label, required, requiredWhen } of fields) {
    const conditions = Object.entries(requiredWhen || {});
    const active = required || (conditions.length && conditions.every(([key, value]) => form[key] === value));
    if (active && changed(id, ...Object.keys(requiredWhen || {})) && empty(form[id])) fail(label + ' 항목이 필요합니다.');
  }
  const range = fields.find(field => field.type === 'dateRange');
  if (range) prepareRange(range, form, patch, old, touch);
  if (categoryId === 'annual_leave' && changed('recordType', 'date', 'days', 'reason', 'year', 'grantDays')) {
    const hidden = form.recordType === 'grant' ? ['date', 'days', 'reason'] : ['year', 'grantDays'];
    for (const id of hidden) {
      if (has(patch, id)) fail('연차 기록 유형에 맞는 항목을 입력해 주세요.');
      delete form[id];
      touch(id);
    }
  }
  if (categoryId === 'video') {
    // Inferring a type during enrichment must not count as the user changing
    // the viewing period, status or episodes on an existing entry.
    if (object(patch.title)) {
      const defaults = tmdbVideoDefaults(patch.title);
      for (const key of ['mediaType', 'detailGenres']) {
        if (!form[key]?.length) {
          form[key] = defaults[key];
          touch(key);
        }
      }
    }
    if (patch.title && patch.title !== old.title) {
      for (const key of ['tmdbId', 'tmdbTitle', 'tmdbMediaType', 'tmdbPosterPath', 'tmdbPosterUrl']) {
        delete form[key];
        touch(key);
      }
    }
    if (isMovieRecord(form)) {
      if (patch.watchPeriod || patch.episodeStart || patch.episodeEnd) fail('영화는 시청일만 입력해 주세요.');
      if (changed('date') || (changed('mediaType') && (!object(patch.title) || patch.mediaType))) {
        touch('startDate', 'endDate', 'watchPeriod', 'episodeStart', 'episodeEnd', 'watchStatus');
      }
    } else if (form.episodeStart && form.episodeEnd && toNumber(form.episodeEnd) < toNumber(form.episodeStart)) {
      fail('시청 회차를 확인해 주세요.');
    }
  }
  if (categoryId === 'workout' && changed('durationSeconds', 'distanceMeters')) touch('averagePaceSeconds', 'averageSpeedKmh');
  const financeChanged = changed(...fields.filter(field => ['money', 'lineItems'].includes(field.type)).map(field => field.id),
    'payRelation', 'peopleCount', 'salaryBasis', 'bonus', 'deliveryTotalMode', 'travelTotalMode', 'currency', 'exchangeRate');
  const investmentChanged = categoryId === 'investment' && Object.keys(patch).some(key => !['memo', 'rating'].includes(key));
  if (investmentChanged) prepareInvestment(form, patch, touch);
  if (financeChanged) prepareTotals(categoryId, form, patch, existing, touch);

  // A legacy total-only bill or imported TCX file may have no modern input
  // fields. A note-only edit must leave the old amounts and metadata intact.
  let cleaned;
  try {
    cleaned = existing && !financeChanged && ['overseasTravel', 'delivery', 'dining'].includes(categoryId)
      ? form : cleanRecordData(categoryId, form);
  } catch {
    fail('기록의 항목과 환산 금액을 확인해 주세요.');
  }
  const data = existing ? { ...old } : cleaned;
  if (existing) {
    for (const key of touched) {
      if (has(cleaned, key)) data[key] = cleaned[key];
      else delete data[key];
    }
  }
  // The calculation input may exclude old unpriced menu names while the
  // stored data deliberately still contains those names.
  const columns = deriveRecordColumns(categoryId, cleaned);
  if (existing) {
    const preserve = key => { if (has(existing, key)) columns[key] = existing[key]; };
    if (!financeChanged && !investmentChanged) preserve('amount');
    if (categoryId !== 'salary' || !financeChanged) preserve('income_amount');
    if (!changed('rating')) preserve('rating');
    if (!changed('date', 'sellDate', 'recordType', 'year', range?.id)) preserve('occurred_on');
    if (!changed(category.titleField, 'store', 'maintenanceType', 'recordType', 'symbol', 'year', 'grantDays', 'reason', 'days')
      && !(categoryId === 'annual_leave' && patch.date)) preserve('title');
  }
  if (!validDate(columns.occurred_on) || [columns.amount, columns.income_amount].some(value =>
    !Number.isFinite(value) || value < 0 || value > maxTotal)) fail('날짜나 금액을 확인해 주세요.');
  return { category_id: categoryId, data, ...columns };
}
