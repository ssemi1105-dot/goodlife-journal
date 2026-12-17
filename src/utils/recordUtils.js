import { CATEGORY_MAP, DEFAULT_FINANCE_MODES } from '../data/categoryDefinitions.js';
import { validDate } from './isoDate.js';
import { travelCosts } from './travelCosts.js';

export function todayIso(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function toNumber(value) {
  if (Array.isArray(value)) {
    return value.reduce((sum, item) => sum + (item && typeof item === 'object' ? calcLineItemAmount(item) : toNumber(item)), 0);
  }
  if (value && typeof value === 'object') return 0;
  if (value === null || value === undefined || value === '') return 0;
  const number = Number(String(value).replaceAll(',', ''));
  return Number.isFinite(number) ? number : 0;
}

function lineItemQuantity(value) {
  return value === '' || value == null ? 1 : toNumber(value);
}

export function calcLineItemAmount(item = {}) {
  if (item.pricingMode === 'amount') return toNumber(item.amount ?? item.price);
  const quantity = lineItemQuantity(item.quantity);
  const unitPrice = toNumber(item.unitPrice);
  const discountAmount = toNumber(item.discountAmount);
  if (item.pricingMode === 'unit' || (item.unitPrice !== '' && item.unitPrice !== null && item.unitPrice !== undefined)) {
    const gross = unitPrice * quantity;
    const paid = Math.max(0, gross - discountAmount);
    // Reconstructed unit prices (e.g. 900 / 7) can leave a fractional residue.
    return Math.abs(paid - Math.round(paid)) <= Number.EPSILON * Math.max(1, gross) ? Math.round(paid) : paid;
  }
  return toNumber(item.amount ?? item.price);
}

export function normalizeLineItem(item = {}, quantityMode = false) {
  if (!quantityMode) return { ...item, pricingMode: 'amount', unitPrice: null, quantity: null, discountAmount: 0, amount: item.amount ?? item.price ?? '' };
  const quantity = lineItemQuantity(item.quantity);
  const unitPrice = item.unitPrice ?? ((toNumber(item.amount ?? item.price) + toNumber(item.discountAmount)) / (quantity || 1));
  return { ...item, pricingMode: 'unit', unitPrice, quantity };
}

export function deliverySubtotal({ menuItems, deliveryFee }) {
  // Delivery rows use amounts, even when an old row still carries a unit price.
  const menu = Array.isArray(menuItems) ? menuItems : [];
  return menu.reduce((sum, item) => sum + toNumber(item?.amount ?? item?.price ?? item), toNumber(deliveryFee));
}

export function deliveryPayment(data, savedAmount) {
  const subtotal = deliverySubtotal(data);
  const total = data.totalAmount === '' ? savedAmount : data.totalAmount ?? savedAmount;
  const hasTotal = total != null && total !== '';
  // Preserve an existing receipt's paid amount when its breakdown doesn't match.
  // Unmarked drafts with line items keep the old automatic calculation.
  const legacyOverride = !data.deliveryTotalMode && (savedAmount != null || !data.menuItems?.length)
    && hasTotal && toNumber(total) !== subtotal;
  const manual = (data.deliveryTotalMode === 'manual' && hasTotal) || legacyOverride;
  return { deliveryTotalMode: manual ? 'manual' : 'auto', totalAmount: manual ? toNumber(total) : subtotal };
}

export function getSalaryNet(data = {}) {
  return data.salaryBasis === '세전'
    ? Math.max(0, toNumber(data.grossAmount) - toNumber(data.tax))
    : toNumber(data.netAmount);
}

export function formatMoney(value) {
  return `${Math.round(toNumber(value)).toLocaleString('ko-KR')}원`;
}

export function getMenuPreview(data = {}) {
  // Older records may have a single menu string instead of line items.
  for (const source of [data.menuItems, data.items, data.menu]) {
    const rows = Array.isArray(source) ? source : [source];
    const names = rows
      .map((item) => typeof item === 'string' ? item : item?.name)
      .filter((name) => typeof name === 'string' && name.trim())
      .map((name) => name.trim());
    if (names.length) {
      return {
        label: names.length > 1 ? `${names[0]} 외 ${names.length - 1}개` : names[0],
        fullText: names.join(', '),
      };
    }
  }
  return { label: '', fullText: '' };
}

export function calcKpass(data = {}) {
  const chargeAmount = toNumber(data.chargeAmount);
  const refundAmount = toNumber(data.refundAmount);
  const netCost = Math.max(0, chargeAmount - refundAmount);
  const refundRate = chargeAmount > 0
    ? ((refundAmount / chargeAmount) * 100).toFixed(1)
    : '0.0';
  return { chargeAmount, refundAmount, netCost, refundRate };
}

export function getKpassRecordDate(record = {}) {
  const date = record.data?.date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return date;
  // Old K-pass rows used the month's first day as a synthetic occurred_on.
  const occurred = record.occurred_on || '';
  return /^\d{4}-\d{2}-\d{2}$/.test(occurred) && !occurred.endsWith('-01') ? occurred : '';
}

export function getKpassMonth(record = {}) {
  const explicit = String(record.data?.yearMonth || '').trim();
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(explicit)) return explicit;
  for (const date of [record.data?.date, record.occurred_on]) {
    const month = String(date || '').slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return month;
  }
  return 'unknown';
}

export function formatKpassMonth(month) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? `${month.slice(0, 4)}년 ${Number(month.slice(5))}월` : '연월 미지정';
}

export function summarizeKpass(records = []) {
  const summary = records.reduce((total, record) => {
    if (record.category_id !== 'kpass') return total;
    const { chargeAmount, refundAmount } = calcKpass(record.data || {});
    total.chargeAmount += chargeAmount;
    total.refundAmount += refundAmount;
    return total;
  }, { chargeAmount: 0, refundAmount: 0 });
  return { ...summary, refundRate: summary.chargeAmount > 0 ? (summary.refundAmount / summary.chargeAmount * 100).toFixed(1) : '0.0' };
}

export function groupKpassByMonth(records = []) {
  const months = new Map();
  for (const record of records) {
    if (record.category_id !== 'kpass') continue;
    const month = getKpassMonth(record);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(record);
  }
  return [...months].sort(([a], [b]) => a === 'unknown' ? 1 : b === 'unknown' ? -1 : b.localeCompare(a))
    .map(([month, entries]) => ({
      month,
      ...summarizeKpass(entries),
      records: [...entries].sort((a, b) => getKpassRecordDate(b).localeCompare(getKpassRecordDate(a))
        || String(b.created_at || '').localeCompare(String(a.created_at || ''))
        || String(b.id || '').localeCompare(String(a.id || ''))),
    }));
}

export function calcAnnualLeave(records = [], year) {
  const targetYear = year || new Date().getFullYear();
  const yearStr = String(targetYear);

  const grantRecord = records
    .filter((record) => record.data?.recordType === 'grant' && String(record.data?.year) === yearStr)
    .sort((a, b) => `${b.updated_at || ''}${b.created_at || ''}`.localeCompare(`${a.updated_at || ''}${a.created_at || ''}`))[0];
  const grantDays = toNumber(grantRecord?.data?.grantDays);

  const usedDays = records
    .filter((record) => record.data?.recordType === 'use' && record.data?.date?.startsWith(yearStr))
    .reduce((sum, record) => sum + toNumber(record.data?.days), 0);

  const remainDays = Math.max(0, grantDays - usedDays);
  const usedRate = grantDays > 0 ? (usedDays / grantDays) * 100 : 0;

  return { grantDays, usedDays, remainDays, usedRate };
}

export function getMeetingName(record) {
  const name = record.data?.meetingName;
  return typeof name === 'string' && name.trim() ? name : record.title || '';
}

export function getRecordTitle(categoryId, data = {}) {
  const category = CATEGORY_MAP[categoryId];
  if (!category) return data.title || '기록';
  if (categoryId === 'investment') {
    const type = getInvestmentRecordType(data);
    const name = data.assetName || data.symbol || data.ticker || '투자';
    if (type === 'watch') return `${name} 관심`;
    if (type === 'sell') return `${name} 매도`;
    return `${name} 매수`;
  }
  if (categoryId === 'exercise') return data.bodyWeight ? `체중 ${toNumber(data.bodyWeight)}kg` : data.type || '체중관리';
  if (categoryId === 'hospital') return data.hospitalName || data.hospital || '병원진료';
  if (categoryId === 'kpass') return data.yearMonth || 'K-pass';
  if (categoryId === 'annual_leave') {
    if (data.recordType === 'grant') return `📋 ${data.year || ''}년 연차 부여 — ${toNumber(data.grantDays)}일`;
    if (data.recordType === 'use') {
      const reason = data.reason ? ` (${data.reason})` : '';
      return `✂️ ${data.date || ''} — ${toNumber(data.days)}일 사용${reason}`;
    }
    return '연차관리';
  }
  if (categoryId === 'shopping') {
    const items = data.productItems || data.items || [];
    const first = Array.isArray(items) ? items.find((item) => item?.name) : null;
    return data.store || data.storeName || data.product || first?.name || '쇼핑';
  }
  if (categoryId === 'vehicle') {
    const vehicleName = data.vehicleName || '차량';
    return data.maintenanceType ? `${data.maintenanceType} · ${vehicleName}` : vehicleName;
  }
  const raw = data[category.titleField];
  if (typeof raw === 'object' && (raw?.title || raw?.tmdbTitle)) return raw.title || raw.tmdbTitle;
  if (Array.isArray(raw)) {
    const names = raw
      .map((item) => (item && typeof item === 'object' ? item.name : item))
      .filter(Boolean);
    if (names.length > 0) return names.join(', ');
  }
  return raw || category.label;
}

export function getRecordRating(data = {}) {
  return toNumber(data.rating);
}

export function isMovieRecord(data = {}) {
  if (!data) return false;
  if (data.mediaType) return data.mediaType === '영화' || data.mediaType === 'movie';
  return (data.title?.mediaType || data.title?.tmdbMediaType || data.tmdbMediaType) === 'movie';
}

export function recordDate(record) {
  const data = record.data || {};
  // A meeting has one editable date. Older rows may have a different indexed day.
  if (record.category_id === 'meeting') {
    if (validDate(data.date)) return data.date;
    return validDate(record.occurred_on) ? record.occurred_on : '';
  }
  // Older movie rows can have a hidden range left over from another title.
  if (record.category_id === 'video' && isMovieRecord(data)) {
    return data.date || record.occurred_on || data.startDate || data.endDate || '';
  }
  return record.occurred_on || data.date || '';
}

export function newestRecordsFirst(a, b) {
  return `${recordDate(b)}${b.created_at || ''}${b.id || ''}`.localeCompare(`${recordDate(a)}${a.created_at || ''}${a.id || ''}`);
}

export function deriveRecordColumns(categoryId, formData = {}) {
  const category = CATEGORY_MAP[categoryId];
  const title = getRecordTitle(categoryId, formData);
  const occurredOn = formData.startDate || formData.date || todayIso();
  const amountField = category?.fields.find((field) => field.id === category.amountField);
  let amount = 0;
  if (categoryId === 'dining') amount = diningPayment(formData).personalAmount;
  else if (amountField?.type === 'lineItems') {
    amount = (formData[amountField.id] || []).reduce((sum, item) => sum + calcLineItemAmount(normalizeLineItem(item, amountField.quantityMode)), 0);
  } else if (category?.amountField) amount = toNumber(formData[category.amountField]);
  if (['shopping', 'workMeal'].includes(categoryId)) {
    const items = formData.menuItems || formData.productItems || formData.items;
    if (Array.isArray(items)) amount = items.reduce((sum, item) => sum + calcLineItemAmount(normalizeLineItem(item, amountField?.quantityMode)), 0);
  }
  if (categoryId === 'investment') {
    const type = getInvestmentRecordType(formData);
    if (type === 'buy') {
      amount = calcInvestment(formData).buyTotal;
    } else {
      amount = 0;
    }
  }
  if (categoryId === 'overseasTravel') amount = travelCosts(formData).krwAmount ?? 0;
  if (categoryId === 'delivery') amount = deliveryPayment(formData).totalAmount;
  if (categoryId === 'hospital') amount = toNumber(formData.netMedicalCost);
  if (categoryId === 'kpass') amount = calcKpass(formData).netCost;
  if (categoryId === 'annual_leave') amount = 0;
  let occurred_on = occurredOn;
  if (categoryId === 'meeting') occurred_on = validDate(formData.date) ? formData.date : todayIso();
  if (categoryId === 'video' && isMovieRecord(formData)) occurred_on = formData.date || occurredOn;
  if (categoryId === 'investment' && getInvestmentRecordType(formData) === 'sell') {
    occurred_on = formData.sellDate || occurredOn;
  }
  if (categoryId === 'kpass') occurred_on = formData.date || (formData.yearMonth ? `${formData.yearMonth}-01` : occurredOn);
  if (categoryId === 'annual_leave') {
    occurred_on = formData.recordType === 'grant'
      ? `${formData.year || new Date().getFullYear()}-01-01`
      : formData.date || todayIso();
  }
  const baseIncome = categoryId === 'salary' ? getSalaryNet(formData) : category?.incomeField ? toNumber(formData[category.incomeField]) : 0;
  const incomeAmount = categoryId === 'salary' && formData.bonus
    ? baseIncome + toNumber(formData.bonusAmount)
    : baseIncome;
  const rating = getRecordRating(formData) || null;

  return { title, occurred_on, amount, income_amount: incomeAmount, rating };
}

export function getFinanceMode(categoryId, financeModes = {}) {
  return financeModes[categoryId] || DEFAULT_FINANCE_MODES[categoryId] || 'excluded';
}

export function getRecordFinanceValue(record, financeModes = {}) {
  const mode = getFinanceMode(record.category_id, financeModes);
  if (mode === 'expense') return { expense: recordAmount(record), income: 0 };
  if (mode === 'income') return { expense: 0, income: toNumber(record.income_amount || recordAmount(record)) };
  return { expense: 0, income: 0 };
}

export function summarizeMonth(records, financeModes, date = new Date()) {
  const year = date.getFullYear();
  const month = date.getMonth();

  return records.reduce(
    (summary, record) => {
      const occurred = new Date(`${recordDate(record)}T00:00:00`);
      if (occurred.getFullYear() !== year || occurred.getMonth() !== month) return summary;

      const value = getRecordFinanceValue(record, financeModes);
      summary.count += 1;
      summary.expense += value.expense;
      summary.income += value.income;
      return summary;
    },
    { count: 0, expense: 0, income: 0 },
  );
}

export function getPeriodRange(period = 'month', date = new Date()) {
  const start = new Date(date);
  const end = new Date(date);
  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);

  if (period === 'week') {
    const day = start.getDay();
    const mondayOffset = day === 0 ? -6 : 1 - day;
    start.setDate(start.getDate() + mondayOffset);
    end.setTime(start.getTime());
    end.setDate(start.getDate() + 6);
    end.setHours(23, 59, 59, 999);
  } else if (period === 'month') {
    start.setDate(1);
    end.setMonth(start.getMonth() + 1, 0);
  } else if (period === 'quarter') {
    const quarterStart = Math.floor(start.getMonth() / 3) * 3;
    start.setMonth(quarterStart, 1);
    end.setFullYear(start.getFullYear(), quarterStart + 3, 0);
  } else if (period === 'year') {
    start.setMonth(0, 1);
    end.setMonth(11, 31);
  }

  return {
    start: todayIso(start),
    end: todayIso(end),
  };
}

export function summarizePeriod(records, financeModes, period = 'month', date = new Date()) {
  const range = getPeriodRange(period, date);
  return records.reduce(
    (summary, record) => {
      const day = recordDate(record);
      if (day < range.start || day > range.end) return summary;
      const value = getRecordFinanceValue(record, financeModes);
      summary.count += 1;
      summary.expense += value.expense;
      summary.income += value.income;
      return summary;
    },
    { count: 0, expense: 0, income: 0, range },
  );
}

export function summarizeCategoryTotals(records, financeModes, period = 'month', date = new Date()) {
  const range = getPeriodRange(period, date);
  const totals = new Map();
  records.forEach((record) => {
    const day = recordDate(record);
    if (day < range.start || day > range.end) return;
    const value = getRecordFinanceValue(record, financeModes);
    const current = totals.get(record.category_id) || { categoryId: record.category_id, expense: 0, income: 0, count: 0 };
    current.expense += value.expense;
    current.income += value.income;
    current.count += 1;
    totals.set(record.category_id, current);
  });
  return [...totals.values()].sort((a, b) => b.expense - a.expense || b.income - a.income);
}

export function flattenSearchText(record) {
  function values(value) {
    if (Array.isArray(value)) return value.flatMap(values);
    if (value && typeof value === 'object') return Object.entries(value)
      .filter(([key]) => !['signedUrl', 'previewUrl', 'url', 'path', '_clientId'].includes(key))
      .flatMap(([, item]) => values(item));
    return value === null || value === undefined ? [] : [String(value)];
  }
  return [record.title, record.category_id, CATEGORY_MAP[record.category_id]?.label, ...values(record.data || {})]
    .filter((value) => value !== null && value !== undefined)
    .join(' ')
    .normalize('NFC')
    .toLowerCase();
}

export function filterRecords(records, filters = {}, textByRecord) {
  const query = filters.query?.trim().normalize('NFC').toLowerCase();
  const minAmount = filters.minAmount == null || filters.minAmount === '' ? null : toNumber(filters.minAmount);
  const maxAmount = filters.maxAmount == null || filters.maxAmount === '' ? null : toNumber(filters.maxAmount);
  const minRating = toNumber(filters.minRating);

  return records
    .filter((record) => {
      if (filters.categoryId && record.category_id !== filters.categoryId) return false;
      const day = recordDate(record);
      if (filters.dateFrom && day < filters.dateFrom) return false;
      if (filters.dateTo && day > filters.dateTo) return false;
      if (minAmount !== null || maxAmount !== null) {
        const amount = Math.max(recordAmount(record), toNumber(record.income_amount));
        if (minAmount !== null && amount < minAmount) return false;
        if (maxAmount !== null && amount > maxAmount) return false;
      }
      if (minRating && toNumber(record.rating) < minRating) return false;
      if (query) {
        // A search session owns this cache. Editing a row produces a new object.
        let text = textByRecord?.get(record);
        if (text === undefined) {
          text = flattenSearchText(record);
          textByRecord?.set(record, text);
        }
        if (!text.includes(query)) return false;
      }
      return true;
    })
    .sort(newestRecordsFirst);
}

export function diningPayment(input, savedAmount) {
  const data = input || {};
  const items = Array.isArray(data.menuItems) ? data.menuItems.filter(item => item && typeof item === 'object') : [];
  // A saved legacy bill can contain only menu names. Draft rows, including a cleared
  // last row, must instead take precedence over any previous total during editing.
  const itemTotal = items.reduce((sum, item) => sum + calcLineItemAmount(normalizeLineItem(item, true)), 0);
  const diningTotal = savedAmount != null
    ? toNumber(data.diningTotal ?? (itemTotal || data.amount || savedAmount))
    : items.length ? itemTotal : toNumber(data.diningTotal ?? data.amount);
  if (data.payRelation === '얻어먹음') return { diningTotal, personalAmount: 0 };
  if (data.payRelation !== '더치페이') return { diningTotal, personalAmount: diningTotal };
  const people = toNumber(data.peopleCount);
  const equalShare = Math.round(diningTotal / (Number.isInteger(people) && people >= 2 ? people : 1));
  const manual = data.diningShare != null && data.diningShare !== '';
  return { diningTotal, personalAmount: manual ? toNumber(data.diningShare) : equalShare, equalShare };
}

// Legacy dining rows stored the whole bill in amount. New rows also retain diningTotal.
export function recordAmount(record) {
  return record.category_id === 'dining'
    ? diningPayment(record.data || {}, record.amount).personalAmount
    : toNumber(record.amount);
}

export function getInvestmentRecordType(data = {}) {
  if (data.recordType === 'holding') return 'buy';
  if (data.recordType === 'sold') return 'sell';
  if (['buy', 'watch', 'sell'].includes(data.recordType)) return data.recordType;
  if (data.sellDate || data.sellPrice || data.soldQuantity || data.realizedProfit) return 'sell';
  if (data.targetPrice && !data.quantity && !data.avgBuyPrice) return 'watch';
  return 'buy';
}

function normalizeInvestmentText(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

export function getInvestmentAssetKey(data = {}) {
  const market = normalizeInvestmentText(data.market || 'KR');
  const identity = normalizeInvestmentText(data.symbol) || normalizeInvestmentText(data.ticker) || normalizeInvestmentText(data.assetName);
  return identity ? `${market}:${identity}` : '';
}

export function formatInvestmentValue(value, market, unitPrice = false) {
  const price = toNumber(value);
  if (normalizeInvestmentText(market) === 'US') {
    return price.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: unitPrice ? 4 : 2 });
  }
  return unitPrice ? `${price.toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원` : formatMoney(price);
}

function orderedTrades(records, affected) {
  return records.filter(record => record.category_id === 'investment'
    && (!affected || affected.has(getInvestmentAssetKey(record.data || {}))))
    .sort((a, b) => `${a.occurred_on || ''}${a.created_at || ''}${a.id || ''}`.localeCompare(`${b.occurred_on || ''}${b.created_at || ''}${b.id || ''}`));
}

function checkTradeBalances(ordered, newBuy = null) {
  const balances = new Map();
  let beforeNewBuy = Boolean(newBuy);
  let warning = '';
  for (const record of ordered) {
    if (record === newBuy) beforeNewBuy = false;
    const data = record.data || {};
    const type = getInvestmentRecordType(data);
    const key = getInvestmentAssetKey(data);
    if (type === 'watch') continue;
    const quantity = toNumber(type === 'sell' ? data.soldQuantity || data.quantity : data.quantity);
    if (!key || quantity <= 0) throw new Error('종목과 0보다 큰 거래수량을 입력해주세요.');
    const balance = balances.get(key) || 0;
    if (type === 'sell' && quantity > balance + 0.0000001) {
      // Older versions allowed a stand-alone sale. Keep the same zero floor
      // as the holdings view, only for history strictly before a new buy.
      if (beforeNewBuy) {
        warning ||= `${record.occurred_on} 매도에 해당하는 매수 기록이 부족해요. 이번 매수는 현재 보유 내역에 반영돼요.`;
        balances.set(key, 0);
        continue;
      }
      throw new Error(`${record.occurred_on} ${data.assetName || data.symbol || '종목'}: 당시 보유수량은 ${balance}주입니다. 매수·매도 날짜와 수량을 확인해주세요.`);
    }
    balances.set(key, type === 'sell' ? Math.max(0, balance - quantity) : balance + quantity);
  }
  return warning;
}

export function validateInvestmentLedger(records = [], assetKeys = null) {
  checkTradeBalances(orderedTrades(records, assetKeys ? new Set(assetKeys) : null));
}

// Preview and save use the same chronological check. Editing a trade can
// affect both its original symbol and the newly selected one.
export function planInvestmentChange(records, data, editing = null, draftId = null) {
  const key = getInvestmentAssetKey(data);
  if (!key) throw new Error('종목명이나 종목코드 중 하나는 입력해주세요.');
  const affected = new Set([key]);
  if (editing) affected.add(getInvestmentAssetKey(editing.data));
  const candidate = {
    id: editing?.id || draftId, category_id: 'investment', data,
    occurred_on: deriveRecordColumns('investment', data).occurred_on,
    created_at: editing?.created_at || new Date().toISOString(),
  };
  const others = records.filter(row => !candidate.id || row.id !== candidate.id);
  const trades = orderedTrades([...others, candidate], affected);
  const isNewBuy = !editing && getInvestmentRecordType(data) === 'buy';
  const warning = checkTradeBalances(trades, isNewBuy ? candidate : null);
  return { trades, warning };
}

export function buildInvestmentLedger(records = []) {
  const investmentRecords = orderedTrades(records);
  const positionsByKey = new Map();
  const watchRecords = [];
  const transactions = [];

  investmentRecords.forEach((record) => {
    const data = record.data || {};
    const type = getInvestmentRecordType(data);
    if (type === 'watch') {
      watchRecords.push(record);
      return;
    }

    const key = getInvestmentAssetKey(data);
    if (!key) return;
    const current = positionsByKey.get(key) || {
      key,
      market: data.market || 'KR',
      symbol: data.symbol || data.ticker || '',
      assetName: data.assetName || data.symbol || data.ticker || '투자',
      investmentType: data.investmentType || '국내주식',
      quantity: 0,
      costBasis: 0,
      currentPrice: 0,
      realizedProfit: 0,
      buyRecords: [],
      sellRecords: [],
      latestRecord: record,
    };

    current.market = data.market || current.market;
    current.symbol = data.symbol || data.ticker || current.symbol;
    current.assetName = data.assetName || current.assetName;
    current.investmentType = data.investmentType || current.investmentType;
    if (toNumber(data.currentPrice) > 0) current.currentPrice = toNumber(data.currentPrice);
    current.latestRecord = record;

    if (type === 'buy') {
      const quantity = toNumber(data.quantity);
      const unitPrice = toNumber(data.avgBuyPrice || data.buyPrice);
      current.quantity += quantity;
      current.costBasis += unitPrice > 0 ? unitPrice * quantity : toNumber(data.buyAmount);
      current.buyRecords.push(record);
      transactions.push(record);
    } else if (type === 'sell') {
      const soldQuantity = toNumber(data.soldQuantity || data.quantity);
      const averageCost = current.quantity > 0
        ? current.costBasis / current.quantity
        : toNumber(data.avgBuyPrice || data.buyPrice);
      const matchedQuantity = Math.min(current.quantity, soldQuantity);
      const matchedCost = averageCost * matchedQuantity;
      current.quantity = Math.max(0, current.quantity - matchedQuantity);
      current.costBasis = Math.max(0, current.costBasis - matchedCost);
      if (current.quantity < 0.0000001) {
        current.quantity = 0;
        current.costBasis = 0;
        current.currentPrice = 0;
      }
      current.realizedProfit += (toNumber(data.sellPrice) * soldQuantity) - (averageCost * soldQuantity) - toNumber(data.feeTax);
      current.sellRecords.push(record);
      transactions.push(record);
    }

    positionsByKey.set(key, current);
  });

  const positions = [...positionsByKey.values()]
    .filter((position) => position.quantity > 0.0000001)
    .map((position) => {
      const avgBuyPrice = position.quantity > 0 ? position.costBasis / position.quantity : 0;
      const currentTotal = position.currentPrice * position.quantity;
      const profit = currentTotal - position.costBasis;
      const rate = position.costBasis > 0 ? (profit / position.costBasis) * 100 : 0;
      return {
        ...position,
        avgBuyPrice,
        buyTotal: position.costBasis,
        currentTotal,
        profit,
        rate,
      };
    })
    .sort((a, b) => b.currentTotal - a.currentTotal || a.assetName.localeCompare(b.assetName, 'ko'));

  return {
    positions,
    watchRecords: [...watchRecords].sort((a, b) => `${b.occurred_on}${b.created_at}`.localeCompare(`${a.occurred_on}${a.created_at}`)),
    transactions: [...transactions].sort((a, b) => `${b.occurred_on}${b.created_at}`.localeCompare(`${a.occurred_on}${a.created_at}`)),
  };
}

// Replay the ledger, including later sales, so a backdated buy previews the same balance as saving it.
export function previewInvestmentBuy(records, data, editing = null) {
  const key = getInvestmentAssetKey(data);
  if (!key || getInvestmentRecordType(data) !== 'buy') return null;
  const trades = records.filter(row => row.category_id === 'investment' && getInvestmentAssetKey(row.data || {}) === key);
  const before = buildInvestmentLedger(trades).positions[0];
  if (toNumber(data.quantity) <= 0 || toNumber(data.avgBuyPrice) <= 0) return { before };
  try {
    const { trades: next, warning } = planInvestmentChange(records, data, editing);
    const after = buildInvestmentLedger(next).positions.find(position => position.key === key);
    return { before, after, warning };
  } catch (error) {
    return { before, error: error.message };
  }
}

export function calcInvestment(data = {}) {
  const quantity = toNumber(data.quantity);
  const avgBuyPrice = toNumber(data.avgBuyPrice);
  const currentPrice = toNumber(data.currentPrice);
  const quantityBuyTotal = avgBuyPrice * quantity;
  const quantityCurrentTotal = currentPrice * quantity;
  const legacyBuyTotal = toNumber(data.buyPrice) * toNumber(data.quantity);
  const legacyCurrentTotal = toNumber(data.currentPrice) * toNumber(data.quantity);
  const buyTotal = quantityBuyTotal || toNumber(data.buyAmount) || legacyBuyTotal;
  const currentTotal = quantityCurrentTotal || toNumber(data.currentAmount) || legacyCurrentTotal;
  const profit = currentTotal - buyTotal;
  const rate = toNumber(data.profitLossRate) || (buyTotal > 0 && currentTotal > 0 ? (profit / buyTotal) * 100 : 0);
  return { buyTotal, currentTotal, profit, rate, quantity, avgBuyPrice, currentPrice };
}

export function calcSoldInvestment(data = {}) {
  const soldQuantity = toNumber(data.soldQuantity) || toNumber(data.quantity);
  const avgBuyPrice = toNumber(data.avgBuyPrice);
  const sellPrice = toNumber(data.sellPrice);
  const feeTax = toNumber(data.feeTax);
  const buyTotal = avgBuyPrice * soldQuantity;
  const sellTotal = sellPrice * soldQuantity;
  const profit = sellTotal - buyTotal - feeTax;
  const rate = buyTotal > 0 ? (profit / buyTotal) * 100 : 0;
  return { soldQuantity, avgBuyPrice, sellPrice, feeTax, buyTotal, sellTotal, profit, rate };
}

export function formatPeriod(data = {}) {
  const start = data.startDate || data.date;
  const end = data.endDate;
  if (!start) return '';
  const format = (value) => value.replaceAll('-', '.');
  if (end && end !== start) return `${format(start)} ~ ${format(end)}`;
  return format(start);
}
