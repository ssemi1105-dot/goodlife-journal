import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

process.env.TZ = 'Asia/Seoul';
let server, utils, storage, weather, exports, RecordCard, kpassComponents, presentation, summaries, DetailFields, LeaveGrid, categories, categoryNavigation;
before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  utils = await server.ssrLoadModule('/src/utils/recordUtils.js');
  storage = await server.ssrLoadModule('/src/services/recordStorage.js');
  weather = await server.ssrLoadModule('/src/services/weatherClient.js');
  exports = await server.ssrLoadModule('/src/components/DataExportPanel.jsx');
  RecordCard = (await server.ssrLoadModule('/src/components/RecordCard.jsx')).default;
  kpassComponents = await server.ssrLoadModule('/src/components/KpassRecords.jsx');
  presentation = await server.ssrLoadModule('/src/utils/recordPresentation.js');
  summaries = await server.ssrLoadModule('/src/components/CategoryRecordSummary.jsx');
  DetailFields = (await server.ssrLoadModule('/src/components/RecordDetailFields.jsx')).default;
  LeaveGrid = (await server.ssrLoadModule('/src/components/AnnualLeaveGrid.jsx')).default;
  categories = (await server.ssrLoadModule('/src/data/categoryDefinitions.js')).CATEGORIES;
  categoryNavigation = await server.ssrLoadModule('/src/utils/categoryNavigation.js');
});
after(async () => { await server?.close(); });

test('Japanese home entry is a safe external link while English remains an internal action', async () => {
  const Dashboard = (await server.ssrLoadModule('/src/components/Dashboard.jsx')).default;
  const { MIKAN_URL } = await server.ssrLoadModule('/src/lib/externalLinks.js');
  const props = { profile: {}, records: [], settings: { finance_modes: {} }, filters: {}, onOpenTutor() {}, japaneseTutorUrl: MIKAN_URL };
  const html = renderToStaticMarkup(createElement(Dashboard, props));
  assert.match(html, /<a[^>]*href="https:\/\/mikan\.day\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(html, /aria-label="일본어 튜터 · 미캉 \(새 탭\)"/);
  assert.match(html, /<button[^>]*class="tutor-launch-button"[^>]*>[\s\S]*?영어 튜터<\/button>/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(Dashboard, { ...props, japaneseTutorUrl: undefined })), /mikan\.day/);
});

test('category navigation retains every definition, hidden access, saved favorites and immutable data', () => {
  const records = [{ category_id: 'dining' }, { category_id: 'dining' }, { category_id: 'workMeal' }, { category_id: 'shopping' }];
  const settings = { category_order: ['workMeal', 'dining', 'workMeal', 'legacy-unknown'], hidden_categories: ['dining'], favorite_categories: ['shopping', 'dining', 'workMeal'], sort_by_record_count: true, finance_modes: { workMeal: 'excluded' } };
  const original = JSON.stringify({ records, settings });
  const result = categoryNavigation.getCategoryNavigation(records, settings);
  assert.equal(result.all.length, categories.length);
  assert.equal(new Set(result.all.map(item => item.category.id)).size, categories.length);
  assert.equal(result.all.find(item => item.category.id === 'dining').hidden, true);
  assert.deepEqual(result.favorites.map(item => item.category.id), ['shopping', 'workMeal']);
  assert.deepEqual(result.frequent.map(item => item.category.id), ['workMeal', 'shopping']);
  assert.equal(JSON.stringify({ records, settings }), original);
  assert.equal(categoryNavigation.getCategoryNavigation().all.length, categories.length);
  assert.deepEqual(categoryNavigation.getCategoryNavigation().frequent, []);
});

test('a meeting uses its entered date for the calendar, details, search and save even across months', async () => {
  const { buildCalendarMonth } = await server.ssrLoadModule('/src/utils/calendar.js');
  const row = { id: 'm', category_id: 'meeting', occurred_on: '2026-11-29', title: '친구들과 저녁', amount: 12000,
    data: { date: '2026-12-18', startDate: '2026-11-29', endDate: '2026-12-22', amount: 12000 } };
  const original = structuredClone(row);
  const december = buildCalendarMonth([row], {}, '2026-12').days;
  assert.deepEqual(Object.keys(december), ['2026-12-18']);
  assert.deepEqual(december[row.data.date].records, [row]);
  assert.equal(december[row.data.date].expense, 12000);
  assert.deepEqual(buildCalendarMonth([row], {}, '2026-11').days, {});
  assert.deepEqual(utils.filterRecords([row], { dateFrom: row.data.date, dateTo: row.data.date }), [row]);
  assert.equal(presentation.getRecordPeriod(row), '2026.12.18');
  assert.match(renderToStaticMarkup(createElement(RecordCard, { record: row, homePreview: true, day: row.data.date })), /친구들과 저녁/);
  assert.equal(utils.deriveRecordColumns('meeting', row.data).occurred_on, row.data.date);
  assert.equal(utils.recordDate({ ...row, category_id: 'workout' }), row.occurred_on);
  assert.deepEqual(row, original);
});

test('meetings fall back to the stored day and title only when the entered fields are unusable', async () => {
  const row = { id: 'm', user_id: 'u', updated_at: 'old', category_id: 'meeting', occurred_on: '2026-02-27', title: '동창회',
    data: { date: '2026-02-29', meetingName: ' ' } };
  assert.equal(utils.recordDate(row), row.occurred_on);
  assert.equal(presentation.getRecordPeriod(row), '2026.02.27');
  assert.equal(presentation.presentRecord(row).title, row.title);
  const saved = await storage.persistRecord(fakeClient([row]), {
    categoryId: 'meeting', existingRecord: row, userId: row.user_id, recordId: row.id, formData: row.data,
  });
  assert.equal(saved.occurred_on, row.occurred_on);
  assert.equal(saved.data.date, row.occurred_on);
  assert.equal(saved.title, row.title);
  const renamed = { ...row, data: { date: '2028-02-29', meetingName: '정기 모임' } };
  assert.equal(utils.recordDate(renamed), '2028-02-29');
  assert.equal(presentation.presentRecord(renamed).title, '정기 모임');
});

test('K-pass groups split charges/refunds by assigned month and sorts real transaction dates without mutation', () => {
  const records = [
    { id: 'charge', category_id: 'kpass', occurred_on: '2026-10-01', data: { yearMonth: '2026-10', date: '2026-10-02', chargeAmount: '50,000' } },
    { id: 'refund', category_id: 'kpass', occurred_on: '2026-10-01', data: { yearMonth: '2026-10', date: '2026-11-05', refundAmount: '20000' } },
    { id: 'charge2', category_id: 'kpass', data: { yearMonth: '2026-10', date: '2026-10-15', chargeAmount: 50000 } },
    { id: 'lastYear', category_id: 'kpass', data: { yearMonth: '2025-10', chargeAmount: 30000, refundAmount: 3000 } },
    { id: 'fallback', category_id: 'kpass', occurred_on: '2026-09-01', data: { chargeAmount: 10000 } },
    { id: 'missing', category_id: 'kpass', data: { yearMonth: '2026-13', refundAmount: 1000 } },
    { id: 'other', category_id: 'salary', data: { yearMonth: '2026-10', chargeAmount: 999999 } },
  ];
  const original = structuredClone(records);
  const groups = utils.groupKpassByMonth(records);
  assert.deepEqual(groups.map((group) => group.month), ['2026-10', '2026-09', '2025-10', 'unknown']);
  assert.deepEqual(groups[0].records.map((record) => record.id), ['refund', 'charge2', 'charge']);
  assert.equal(groups[0].chargeAmount, 100000);
  assert.equal(groups[0].refundAmount, 20000);
  assert.equal(groups[0].refundRate, '20.0');
  assert.deepEqual(utils.summarizeKpass(records), { chargeAmount: 140000, refundAmount: 24000, refundRate: '17.1' });
  assert.deepEqual(records, original);
  assert.deepEqual(utils.summarizeKpass([]), { chargeAmount: 0, refundAmount: 0, refundRate: '0.0' });
  assert.equal(utils.summarizeKpass([records[1]]).refundRate, '0.0');
});

test('K-pass preserves entered dates on new saves and does not invent a date for legacy month-only records', () => {
  const data = { yearMonth: '2026-09', date: '2026-10-05', chargeAmount: 50000, refundAmount: 10000 };
  const derived = utils.deriveRecordColumns('kpass', data);
  assert.equal(derived.occurred_on, '2026-10-05');
  assert.equal(derived.amount, 40000, 'existing expense calculation is unchanged');
  assert.equal(utils.getKpassRecordDate({ occurred_on: '2026-09-01', data }), '2026-10-05');
  assert.equal(utils.getKpassRecordDate({ occurred_on: '2026-09-01', data: { yearMonth: '2026-09' } }), '');
  assert.equal(utils.getKpassRecordDate({ data: { date: '2026-09-01' } }), '2026-09-01');
  assert.equal(utils.getKpassRecordDate({ occurred_on: '2026-09-15' }), '2026-09-15');
  assert.equal(utils.deriveRecordColumns('kpass', { yearMonth: '2026-09' }).occurred_on, '2026-09-01');
});

test('K-pass presents only charge/refund cards and a three-value summary, with no net cost UI', () => {
  const records = [{ id: 'a', category_id: 'kpass', amount: 40000, data: { yearMonth: '2026-10', chargeAmount: 50000, refundAmount: 10000 } }];
  const summary = renderToStaticMarkup(createElement(kpassComponents.KpassSummary, { records }));
  for (const text of ['총 충전비용', '총 환급비용', '환급률', '20.0%']) assert.ok(summary.includes(text));
  const list = renderToStaticMarkup(createElement(kpassComponents.KpassMonthlyList, { records, onOpenMonth() {} }));
  assert.match(list, /2026년 10월/);
  assert.match(list, /50,000원/);
  assert.match(list, /10,000원/);
  assert.ok(!list.includes('환급률'));
  const card = renderToStaticMarkup(createElement(RecordCard, { record: records[0] }));
  assert.ok(!`${summary}${list}${card}`.includes('순비용'));
});

test('menu previews use real names, support legacy records, and never mutate stored data', () => {
  const data = Object.freeze({ menuItems: Object.freeze([null, { name: ' ' }, { name: ' 김치찌개 ', amount: 9000 }, { name: '계란말이' }]) });
  assert.deepEqual(utils.getMenuPreview(data), { label: '김치찌개 외 1개', fullText: '김치찌개, 계란말이' });
  assert.equal(data.menuItems[2].name, ' 김치찌개 ');
  assert.equal(utils.getMenuPreview({ menu: '비빔밥' }).label, '비빔밥');
  assert.equal(utils.getMenuPreview({ menuItems: [], items: [{ name: '된장찌개' }] }).label, '된장찌개');
  assert.deepEqual(utils.getMenuPreview({ menuItems: [null, { amount: 9000 }] }), { label: '', fullText: '' });
});

test('compact company-meal cards keep full menu and memo text and the authoritative total', () => {
  const record = { category_id: 'workMeal', occurred_on: '2026-10-02', rating: 4.5, amount: 0,
    data: { restaurant: '마당집', menuItems: [{ name: '김치찌개', amount: 9000 }, { name: '계란말이', amount: 3000 }], memo: '실제 저장된 메모' } };
  const html = renderToStaticMarkup(createElement(RecordCard, { record }));
  assert.match(html, /compact-record-menu-name/);
  assert.match(html, /김치찌개 외 1개/);
  assert.match(html, /title="김치찌개, 계란말이"/);
  assert.match(html, /실제 저장된 메모/);
  assert.match(html, /compact-record-amount">0원/);
  assert.equal((html.match(/class="rating-preview-star"/g) || []).length, 5);
  assert.equal((html.match(/width:50%/g) || []).length, 1);
  assert.equal((html.match(/<button /g) || []).length, 1, 'stars are read-only; only the action menu is a button');
});

test('compact video cards preserve flat TMDB titles, period, status, genres and no-poster compatibility', () => {
  const record = { category_id: 'video', rating: null, data: { tmdbTitle: '트로이', startDate: '2026-09-01', endDate: '2026-09-13',
    watchStatus: '시청완료', episodeStart: 1, episodeEnd: 16, detailGenres: ['역사'], memo: '감독판' } };
  const html = renderToStaticMarkup(createElement(RecordCard, { record }));
  for (const text of ['트로이', '시청완료', '1~16화', '감독판', '역사', '2026.09.01', '2026.09.13']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('has-photo'));
  assert.ok(!html.includes('rating-preview'));
  assert.ok(!html.includes('compact-record-menu-name'));
});

test('every category uses the width-safe common shell with category-specific content', () => {
  for (const { id: category_id } of categories) {
    const html = renderToStaticMarkup(createElement(RecordCard, { record: { category_id, data: {}, amount: 1000 } }));
    assert.match(html, /is-presented-record/);
    assert.match(html, /compact-record-header/);
    assert.equal((html.match(/aria-label="기록 메뉴"/g) || []).length, 1);
    if (['video', 'workMeal', 'dining', 'delivery'].includes(category_id)) assert.match(html, /is-compact-record/);
    else assert.match(html, /record-preview-body/);
  }
});

test('display selectors preserve zero values, original records, legacy items and all body measurements', () => {
  const hospital = { category_id: 'hospital', amount: 50000, data: { hospital: '병원', netMedicalCost: 0, medicalCost: 50000, insuranceRefund: 50000 } };
  assert.equal(presentation.presentRecord(hospital).primary.value, '0원');
  const shopping = { category_id: 'shopping', amount: 0, data: { storeName: '구매처', productName: '상품', productPrice: 0 } };
  const original = structuredClone(shopping);
  const view = presentation.getDisplayData(shopping);
  assert.equal(view.productItems[0].amount, 0);
  assert.equal(presentation.presentRecord(shopping).title, '구매처');
  assert.deepEqual(shopping, original);
  const body = presentation.presentRecord({ category_id: 'exercise', data: { bodyWeight: 65.5, armCm: 30, waistCm: 75.5, thighCm: 50, calfCm: 34 } });
  assert.equal(body.primary.value, '65.5kg');
  assert.equal(body.metrics.length, 4);
  assert.equal(presentation.presentRecord({ category_id: 'subscription', data: { active: false } }).status, '비활성');
  assert.equal(presentation.presentRecord({ category_id: 'subscription', data: { active: 'false' } }).status, '비활성');
  assert.ok(presentation.presentRecord({ category_id: 'fishing', data: { weight: '1.2kg' } }).details.includes('1.2kg'));
  assert.ok(presentation.presentRecord({ category_id: 'fishing', data: { weight: '1.2' } }).details.includes('1.2kg'));
  assert.equal(presentation.numberText(0.0001), '0.0001');
  assert.deepEqual(presentation.getDisplayData({ category_id: 'dining', data: { menuItems: ['국밥', '전'] } }).menuItems, [{ name: '국밥' }, { name: '전' }]);
});

test('category summaries show income, recorded savings, and counts without changing finance calculations', () => {
  const records = [
    { category_id: 'salary', occurred_on: '2026-10-05', amount: 0, income_amount: 3100000, data: {} },
    { category_id: 'savings', occurred_on: '2026-10-06', amount: 0, data: { monthlyAmount: 500000 } },
    { category_id: 'video', occurred_on: '2026-09-01', data: {} },
  ];
  const date = new Date('2026-10-10T12:00:00+09:00');
  assert.equal(summaries.categorySummaryValues('salary', records, date)[1].value, '3,100,000원');
  assert.equal(summaries.categorySummaryValues('savings', records, date)[0].value, '500,000원');
  assert.deepEqual(summaries.categorySummaryValues('video', records, date).map(item => item.value), ['1건', '0건']);
  assert.equal(utils.getRecordFinanceValue(records[1]).expense, 0);
});

test('detail fields format currency and disabled state, keep name-only items and foreign units', () => {
  const render = (record) => renderToStaticMarkup(createElement(DetailFields, { record }));
  assert.match(render({ category_id: 'subscription', data: { active: false, billingDay: 15 } }), /비활성/);
  assert.match(render({ category_id: 'subscription', data: { billingDay: 15 } }), /매월 15일/);
  assert.match(render({ category_id: 'fishing', data: { amount: 90000, catchCount: 8 } }), /90,000원/);
  assert.match(render({ category_id: 'hospital', data: { medicalCost: 50000, insuranceRefund: 30000 } }), /50,000원/);
  const local = render({ category_id: 'overseasTravel', data: { currency: 'JPY', localExpenses: [{ name: '라멘', amount: 1200, rating: 4.5 }] } });
  assert.match(local, /JPY/);
  assert.ok(!local.includes('1,200원'));
  assert.match(local, /평점 4.5/);
  const legacy = render({ category_id: 'shopping', data: { items: [{ name: '이름만', price: 0 }] } });
  assert.match(legacy, /이름만/);
  assert.match(legacy, /0원/);
});

test('dining saves the whole bill and counts only the personal payment, including a manual zero', () => {
  const form = { menuItems: [{ name: '정식', unitPrice: 10000, quantity: 3 }], payRelation: '더치페이', peopleCount: '3' };
  for (const [patch, expected] of [
    [{}, 10000], [{ diningShare: '8000' }, 8000], [{ diningShare: '0' }, 0],
    [{ payRelation: '얻어먹음', diningShare: 6000 }, 0], [{ payRelation: '내가쏨', diningShare: 100 }, 30000],
    [{ payRelation: '' }, 30000],
  ]) {
    const data = storage.cleanRecordData('dining', { ...form, ...patch });
    assert.equal(data.diningTotal, 30000);
    if (data.payRelation !== '더치페이') {
      assert.equal(data.peopleCount, undefined);
      assert.equal(data.diningShare, undefined);
    }
    const columns = utils.deriveRecordColumns('dining', data);
    assert.equal(columns.amount, expected);
    assert.equal(utils.recordAmount({ ...columns, category_id: 'dining', data }), expected);
  }
  const cleared = storage.cleanRecordData('dining', { ...form, diningTotal: 30000, menuItems: [{ name: '', unitPrice: '' }] });
  assert.equal(cleared.diningTotal, 0);
  assert.equal(utils.deriveRecordColumns('dining', cleared).amount, 0);
});

test('legacy dining appears consistently in summaries, filters, details and exports without changing backup data', () => {
  const record = { category_id: 'dining', occurred_on: '2026-10-01', amount: 30001,
    data: { menuItems: ['국밥', null, { name: '전' }], payRelation: '더치페이', peopleCount: 2 } };
  const original = structuredClone(record);
  const date = new Date('2026-10-10T12:00:00+09:00');
  assert.equal(utils.summarizeMonth([record], {}, date).expense, 15001);
  assert.equal(utils.summarizePeriod([record], {}, 'month', date).expense, 15001);
  assert.equal(utils.summarizeCategoryTotals([record], {}, 'month', date)[0].expense, 15001);
  assert.equal(utils.filterRecords([record], { maxAmount: 15001 }).length, 1);
  assert.equal(utils.filterRecords([record], { minAmount: 15002 }).length, 0);
  assert.equal(summaries.categorySummaryValues('dining', [record], date)[1].value, '15,001원');
  assert.equal(presentation.presentRecord(record).primary.value, '15,001원');
  assert.match(renderToStaticMarkup(createElement(DetailFields, { record })), /30,001원/);
  assert.equal(exports.exportFinance(record).expense, 15001);
  assert.equal(exports.toExportRecord(record).amount, 30001);
  assert.deepEqual(record, original);
});

test('movie dates override stale TV ranges in storage, filters, order and summaries while series keep their range', () => {
  const data = { title: { mediaType: 'movie', title: '테스트 영화' }, date: '2026-10-03',
    startDate: '2026-09-01', endDate: '2026-09-30', watchPeriod: {}, episodeStart: 1, episodeEnd: 8 };
  const movie = { category_id: 'video', occurred_on: '2026-09-01', data };
  const series = { ...movie, occurred_on: '2026-09-02', data: { ...data, mediaType: '드라마', startDate: '2026-09-02' } };
  const date = new Date('2026-10-10T12:00:00+09:00');
  const saved = storage.cleanRecordData('video', data);
  assert.equal(saved.startDate, data.date);
  assert.equal(saved.endDate, data.date);
  for (const key of ['episodeStart', 'episodeEnd', 'watchPeriod']) assert.equal(saved[key], undefined);
  assert.equal(utils.deriveRecordColumns('video', data).occurred_on, data.date);
  assert.equal(presentation.getRecordPeriod(movie), '2026.10.03');
  assert.equal(utils.filterRecords([series, movie])[0], movie);
  assert.deepEqual(utils.filterRecords([series, movie], { dateFrom: '2026-10-01' }), [movie]);
  assert.equal(summaries.categorySummaryValues('video', [series, movie], date)[1].value, '1건');
  assert.equal(utils.summarizeMonth([series, movie], {}, date).count, 1);
  assert.equal(exports.toExportRecord(movie).occurred_on, '2026-09-01');
  const tv = storage.cleanRecordData('video', series.data);
  assert.equal(tv.episodeEnd, 8);
  assert.equal(utils.deriveRecordColumns('video', tv).occurred_on, series.occurred_on);
  assert.equal(presentation.getRecordPeriod(series), '2026.09.02 ~ 2026.09.30');
});

test('overseas travel stores conversion inputs, rounds once and preserves a manual card payment', () => {
  const form = { airfare: '300000', lodgingCost: 200000, currency: 'jpy', localExpenses: [{ amount: 501 }, { amount: 499 }] };
  assert.throws(() => storage.cleanRecordData('overseasTravel', form), /환율/);
  const saved = storage.cleanRecordData('overseasTravel', { ...form, exchangeRate: '9.5' });
  assert.equal(saved.travelTotalMode, 'auto');
  assert.equal(saved.krwAmount, 509500);
  assert.equal(utils.deriveRecordColumns('overseasTravel', saved).amount, 509500);
  const record = { category_id: 'overseasTravel', amount: 509500, data: saved };
  assert.match(renderToStaticMarkup(createElement(DetailFields, { record })), /9,500원/);
  assert.equal(storage.cleanRecordData('overseasTravel', { ...saved, exchangeRate: 10 }).krwAmount, 510000);
  const manual = storage.cleanRecordData('overseasTravel', { ...form, krwAmount: '511000' });
  assert.equal(manual.travelTotalMode, 'manual');
  assert.equal(utils.deriveRecordColumns('overseasTravel', manual).amount, 511000);
});

test('annual leave separates grants, keeps each use and decimal days, and orders years and dates', () => {
  const records = [
    { id: 'grant', category_id: 'annual_leave', data: { recordType: 'grant', year: 2026, grantDays: 10.5 } },
    { id: 'half', category_id: 'annual_leave', data: { recordType: 'use', date: '2026-10-01', days: 0.5 } },
    { id: 'full', category_id: 'annual_leave', data: { recordType: 'use', date: '2026-10-03', days: 1 } },
    { id: 'old', category_id: 'annual_leave', data: { recordType: 'use', date: '2025-10-03', days: 1 } },
  ];
  const before = structuredClone(records);
  const groups = presentation.groupAnnualLeave(records);
  assert.deepEqual(groups.map(group => group.year), ['2026', '2025']);
  assert.deepEqual(groups[0].uses.map(record => record.id), ['full', 'half']);
  const html = renderToStaticMarkup(createElement(LeaveGrid, { records }));
  assert.equal((html.match(/class="leave-day-tile"/g) || []).length, 3);
  assert.match(html, /연차 0.5일 사용/);
  assert.match(html, /10.5일/);
  assert.deepEqual(records, before);
  assert.equal(utils.calcAnnualLeave(records, 2026).remainDays, 9);
});

test('amount-only edits override hidden stale unit prices in every line-item category', () => {
  for (const [category, field] of [['workMeal', 'menuItems'], ['delivery', 'menuItems'], ['vehicle', 'expenseItems'], ['overseasTravel', 'localExpenses']]) {
    const normalized = utils.normalizeLineItem({ name: '김치찌개', unitPrice: '9000', amount: '12000', quantity: 1 });
    assert.equal(utils.calcLineItemAmount(normalized), 12000, category);
    const data = storage.cleanRecordData(category, { [field]: [normalized], ...(category === 'overseasTravel' ? { currency: 'KRW' } : {}) });
    assert.equal(utils.toNumber(data[field]), 12000, category);
  }
  assert.equal(utils.deriveRecordColumns('workMeal', { menuItems: [{ name: '김치찌개', unitPrice: 9000, amount: 12000 }] }).amount, 12000);
});

test('quantity, zero quantity, empty price, and discounted legacy totals', () => {
  assert.equal(utils.calcLineItemAmount({ pricingMode: 'unit', unitPrice: 9000, quantity: 2, discountAmount: 1000 }), 17000);
  assert.equal(utils.calcLineItemAmount({ pricingMode: 'unit', unitPrice: 9000, quantity: 0 }), 0);
  assert.equal(utils.calcLineItemAmount({ pricingMode: 'unit', unitPrice: '', quantity: 2, amount: 9000 }), 0);
  assert.equal(utils.calcLineItemAmount(utils.normalizeLineItem({ amount: 17000, quantity: 2, discountAmount: 1000 }, true)), 17000);
});

test('payload trims only at save, drops empty rows and client IDs, preserves name-only items', () => {
  const data = storage.cleanRecordData('shopping', { productItems: [
    { name: '  양말  ', unitPrice: '', quantity: 1, _clientId: 'stable' },
    { name: '', unitPrice: '', quantity: 1, _clientId: 'empty' },
  ] });
  assert.equal(data.productItems.length, 1);
  assert.equal(data.productItems[0].name, '양말');
  assert.equal(data.productItems[0].amount, 0);
  assert.ok(!('_clientId' in data.productItems[0]));
  const freeItem = storage.cleanRecordData('shopping', { productItems: [
    { name: '', unitPrice: '9000', quantity: '0' },
    { name: '', unitPrice: '4000', quantity: 1, discountAmount: 4000 },
  ] });
  assert.deepEqual(freeItem.productItems.map(item => item.amount), [0, 0]);
});

test('delivery menu plus fee is recalculated, not stale total', () => {
  const data = storage.cleanRecordData('delivery', { menuItems: [{ name: '치킨', amount: 20000, unitPrice: 9000 }], deliveryFee: '3000', totalAmount: '12000' });
  assert.equal(data.totalAmount, 23000);
  assert.equal(utils.deriveRecordColumns('delivery', data).amount, 23000);
});

test('blank quantities count as one and explicit zero stays zero in line items, records and home totals', () => {
  for (const [category, field] of [['dining', 'menuItems'], ['shopping', 'productItems']]) {
    const discount = category === 'shopping' ? 1000 : 0;
    for (const quantity of ['', undefined, null, 0, '0', '2']) {
      const units = quantity === '' || quantity == null ? 1 : Number(quantity);
      const expected = Math.max(0, 9000 * units - discount);
      const item = { name: '테스트', unitPrice: '9000', quantity, discountAmount: discount, pricingMode: 'unit' };
      const data = storage.cleanRecordData(category, { [field]: [item] });
      const columns = utils.deriveRecordColumns(category, data);
      assert.equal(utils.calcLineItemAmount(item), expected);
      assert.equal(data[field][0].quantity, units);
      assert.equal(data[field][0].amount, expected);
      assert.equal(columns.amount, expected);
      assert.equal(utils.getRecordFinanceValue({ category_id: category, ...columns }).expense, expected);
      assert.deepEqual(storage.cleanRecordData(category, data), data);
    }
  }
});

test('manual delivery totals survive coupons, fee changes, zero payments and returning to automatic totals', () => {
  const menuItems = [{ name: '치킨', amount: 20000, unitPrice: 9000 }];
  for (const totalAmount of ['18000', '0', 0, 23000]) {
    const form = { menuItems, deliveryFee: '3000', totalAmount, deliveryTotalMode: 'manual' };
    const saved = storage.cleanRecordData('delivery', form);
    const edited = storage.cleanRecordData('delivery', { ...saved, deliveryFee: '4000' });
    assert.equal(edited.deliveryTotalMode, 'manual');
    assert.equal(edited.totalAmount, Number(totalAmount));
    assert.equal(utils.deriveRecordColumns('delivery', edited).amount, Number(totalAmount));
    const automatic = storage.cleanRecordData('delivery', { ...edited, deliveryTotalMode: 'auto' });
    assert.equal(automatic.totalAmount, 24000);
    assert.equal(automatic.deliveryTotalMode, 'auto');
  }
});

test('delivery records with only a payment or a legacy saved amount keep it when reopened', () => {
  const totalOnly = storage.cleanRecordData('delivery', { menuItems: [], totalAmount: '18000' });
  assert.equal(totalOnly.totalAmount, 18000);
  assert.equal(totalOnly.deliveryTotalMode, 'manual');
  assert.equal(utils.deliveryPayment({}, 18000).totalAmount, 18000);
  const legacy = { menuItems: [{ name: '치킨', price: 20000 }], deliveryFee: '3000' };
  assert.deepEqual(utils.deliveryPayment(legacy, 18000), { deliveryTotalMode: 'manual', totalAmount: 18000 });
  assert.deepEqual(utils.deliveryPayment(legacy, 23000), { deliveryTotalMode: 'auto', totalAmount: 23000 });
});

test('salary recomputes every digit and respects explicit after-tax amounts and bonus', () => {
  for (const grossAmount of ['3', '30', '300', '3000', '3000000']) {
    assert.equal(utils.getSalaryNet({ salaryBasis: '세전', grossAmount, tax: 0, netAmount: 3 }), Number(grossAmount));
  }
  assert.equal(utils.deriveRecordColumns('salary', { salaryBasis: '세전', grossAmount: 3000000, tax: 300000, bonus: true, bonusAmount: 100000 }).income_amount, 2800000);
  assert.equal(utils.getSalaryNet({ salaryBasis: '세후', grossAmount: 3000000, tax: 300000, netAmount: 2500000 }), 2500000);
});

test('local morning and period boundaries never slip into the previous UTC date', () => {
  const date = new Date('2026-10-01T00:30:00+09:00');
  assert.equal(utils.todayIso(date), '2026-10-01');
  assert.deepEqual(utils.getPeriodRange('month', date), { start: '2026-10-01', end: '2026-10-31' });
  assert.deepEqual(utils.getPeriodRange('quarter', date), { start: '2026-10-01', end: '2026-12-31' });
  assert.deepEqual(utils.getPeriodRange('year', date), { start: '2026-01-01', end: '2026-12-31' });
  assert.deepEqual(utils.getPeriodRange('week', date), { start: '2026-09-28', end: '2026-10-04' });
});

test('nested menu/product names are searchable without amount filters hiding zero amounts', () => {
  const records = [{ id: 'x', category_id: 'shopping', amount: 0, data: { productItems: [{ name: '김치찌개' }] } }];
  assert.equal(utils.filterRecords(records, { query: '김치찌개' }).length, 1);
  assert.equal(utils.filterRecords(records, { query: '김치찌개'.normalize('NFD') }).length, 1);
});

const buy = { id: 'buy', category_id: 'investment', occurred_on: '2026-05-02', created_at: '1', data: { recordType: 'buy', symbol: '000660', quantity: 10, avgBuyPrice: 100 } };
const sell = { id: 'sell', category_id: 'investment', occurred_on: '2026-05-03', created_at: '2', data: { recordType: 'sell', symbol: '000660', soldQuantity: 4, sellPrice: 110 } };
test('valid sales reduce holdings and use chronological validation', () => {
  assert.doesNotThrow(() => utils.validateInvestmentLedger([sell, buy], new Set(['KR:000660'])));
  assert.equal(utils.buildInvestmentLedger([sell, buy]).positions[0].quantity, 6);
});
test('account illustrations keep the original seven return thresholds and files', async () => {
  const { getInvestmentMood, default: Mood } = await server.ssrLoadModule('/src/components/ui/InvestmentMoodImage.jsx');
  for (const [rate, label] of [[-31, '대참사'], [-30, '절망'], [-20, '슬픔'], [-10, '우울'], [-0.01, '우울'], [0, '평온'], [9.99, '평온'], [10, '기쁨'], [30, '광란']]) {
    assert.equal(getInvestmentMood(rate).label, label);
    const src = '/investment-moods/' + encodeURIComponent(label) + '.png';
    assert.ok(renderToStaticMarkup(createElement(Mood, { rate, background: true })).includes(src));
    const bytes = await readFile(new URL('../public' + src, import.meta.url));
    assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
  }
});
test('additional buys use remaining cost after a sale and replay backdated transactions', () => {
  const data = { ...buy.data, date: '2026-05-04', avgBuyPrice: 160, quantity: 3 };
  const { before, after } = utils.previewInvestmentBuy([sell, buy], data);
  assert.equal(before.quantity, 6);
  assert.equal(after.quantity, 9);
  assert.equal(after.avgBuyPrice, 120);
  assert.equal(after.buyTotal, 1080);
  assert.equal(after.realizedProfit, 40);
  const backdated = utils.previewInvestmentBuy([sell, buy], { ...data, date: '2026-05-01' });
  assert.ok(Math.abs(backdated.after.avgBuyPrice - 1480 / 13) < 1e-10);
  assert.equal(backdated.after.quantity, 9);
  const edited = utils.previewInvestmentBuy([sell, buy], { ...data, date: buy.occurred_on, quantity: 7 }, buy);
  assert.equal(edited.after.quantity, 3);
  assert.equal(edited.after.avgBuyPrice, 160);
  assert.match(utils.previewInvestmentBuy([sell, buy], { ...data, date: buy.occurred_on }, buy).error, /보유수량/);
});
test('new purchases after unmatched historical sales use the visible position and leave history intact', () => {
  const unmatched = { ...sell, id: 'old-sale', occurred_on: '2026-05-01', data: { ...sell.data, recordType: 'sold' } };
  const holding = { ...buy, data: { ...buy.data, recordType: 'holding' } };
  const rows = [holding, unmatched, sell];
  const original = structuredClone(rows);
  const extra = { ...buy.data, date: '2026-05-04', quantity: 3, avgBuyPrice: 160 };
  const preview = utils.previewInvestmentBuy(rows, extra);
  assert.equal(preview.error, undefined);
  assert.match(preview.warning, /2026-05-01/);
  assert.equal(preview.before.quantity, 6);
  assert.equal(preview.after.quantity, 9);
  assert.equal(preview.after.avgBuyPrice, 120);
  const plan = utils.planInvestmentChange(rows, extra, null, 'new-buy');
  assert.equal(plan.warning, preview.warning);
  assert.equal(utils.buildInvestmentLedger(plan.trades).positions[0].buyTotal, 1080);
  assert.deepEqual(rows, original);
  assert.throws(() => utils.validateInvestmentLedger(plan.trades), /2026-05-01/);
  assert.throws(() => utils.planInvestmentChange(rows, { ...extra, quantity: 0 }), /거래수량/);
  assert.throws(() => utils.planInvestmentChange(rows, { ...extra, date: '2026-04-30' }), /당시 보유수량/);
  assert.throws(() => utils.planInvestmentChange(rows, extra, holding), /당시 보유수량/);
  assert.throws(() => utils.planInvestmentChange(rows, { ...sell.data, sellDate: '2026-05-04', soldQuantity: 10 }), /보유수량/);
});

test('a buy after a same-day sale can proceed, unrelated empty symbols never block the new trade', () => {
  const oldSale = { ...sell, created_at: '2026-05-03T00:00:00Z' };
  const unknown = { ...buy, data: { recordType: 'holding', quantity: 0 } };
  const extra = { ...buy.data, date: oldSale.occurred_on, quantity: 2.5, avgBuyPrice: 125 };
  const { trades, warning } = utils.planInvestmentChange([oldSale, unknown], extra);
  assert.match(warning, /2026-05-03/);
  assert.equal(utils.buildInvestmentLedger(trades).positions[0].quantity, 2.5);
  assert.equal(utils.planInvestmentChange([unknown], extra).warning, '');
  assert.throws(() => utils.planInvestmentChange([unknown], { ...extra, symbol: '' }), /종목/);
  assert.throws(() => utils.planInvestmentChange([buy, sell], { ...extra, symbol: 'NEW' }, buy), /보유수량/);
});

test('a new holding resets closed positions, excludes watch entries, and separates markets', () => {
  const old = { ...buy, data: { ...buy.data, currentPrice: 91 } };
  const close = { ...sell, data: { ...sell.data, soldQuantity: 10 } };
  const extra = { ...buy.data, date: '2026-05-04', avgBuyPrice: 120.25, quantity: 2.5 };
  const watch = { ...buy, data: { ...buy.data, recordType: 'watch' } };
  const reopened = utils.previewInvestmentBuy([watch, old, close], extra);
  assert.equal(reopened.before, undefined);
  assert.equal(reopened.after.avgBuyPrice, 120.25);
  assert.equal(reopened.after.quantity, 2.5);
  assert.equal(reopened.after.currentPrice, 0);
  const otherMarket = utils.previewInvestmentBuy([buy], { ...extra, market: 'US' });
  assert.equal(otherMarket.before, undefined);
  assert.equal(otherMarket.after.quantity, 2.5);
  assert.equal(utils.formatInvestmentValue(120.25, 'US', true), '$120.25');
  assert.equal(utils.formatInvestmentValue(120.25, 'KR', true), '120.25원');
});
test('future buys cannot justify an earlier sale; changing/deleting a buy cannot orphan sales', () => {
  assert.throws(() => utils.validateInvestmentLedger([buy, { ...sell, occurred_on: '2026-05-01' }]), /당시 보유수량/);
  assert.throws(() => utils.validateInvestmentLedger([sell]), /당시 보유수량/);
  assert.throws(() => utils.validateInvestmentLedger([{ ...buy, data: { ...buy.data, quantity: 2 } }, sell]), /당시 보유수량/);
  assert.doesNotThrow(() => utils.validateInvestmentLedger([sell], ['KR:OTHER']));
});

test('exports honor excluded categories, retain raw amounts, and neutralize spreadsheet formulas', () => {
  const record = { category_id: 'workMeal', amount: 9000, income_amount: 0, data: { memo: 'test', photos: [{ path: 'u/r/p', signedUrl: 'temporary' }] } };
  assert.deepEqual(exports.exportFinance(record), { expense: 0, income: 0 });
  assert.equal(exports.exportFinance(record, { finance_modes: { workMeal: 'expense' } }).expense, 9000);
  const copy = exports.toExportRecord(record);
  assert.equal(copy.amount, 9000);
  assert.ok(!('signedUrl' in copy.data.photos[0]));
  assert.ok(exports.escapeCsv(' \t=HYPERLINK("x")').startsWith('"\''));
});

test('missing weather code stays missing, zero remains clear weather', async () => {
  assert.equal(weather.getWeatherLabel(null), '');
  assert.equal(weather.getWeatherLabel(0), '맑음');
  const previous = globalThis.fetch;
  try {
    let requested;
    globalThis.fetch = async (url) => { requested = url; return { ok: true, json: async () => ({ daily: { weathercode: [null] } }) }; };
    assert.equal(await weather.fetchWeatherForDate({ date: utils.todayIso() }), null);
    assert.ok(requested.includes('latitude=37.6'));
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ daily: { weathercode: [0], temperature_2m_max: [23] } }) });
    assert.equal((await weather.fetchWeatherForDate({ date: utils.todayIso() })).weatherCode, 0);
    await assert.rejects(weather.fetchWeatherForDate({ date: utils.todayIso(), latitude: '' }), /위도/);
  } finally { globalThis.fetch = previous; }
});

function fakeClient(initial = [], options = {}) {
  const rows = new Map(initial.map((record) => [record.id, structuredClone(record)]));
  const events = [];
  let page = 0;
  return { rows, events, storage: { from: () => ({
    upload: async (path) => { events.push(['upload', path]); return { error: options.uploadError || null }; },
    remove: async (paths) => { events.push(['removePhotos', paths]); return { error: null }; },
  }) }, from: () => {
    let operation = 'select', payload, filters = [], range, columns;
    const builder = {
      select: (fields = '*') => { columns = fields; return builder; },
      eq: (key, value) => { filters.push([key, value]); return builder; },
      lte: () => builder,
      order: () => builder,
      range: (start, end) => { range = [start, end]; return builder; },
      update: (data) => { operation = 'update'; payload = data; return builder; },
      insert: (data) => { operation = 'insert'; payload = data; return builder; },
      delete: () => { operation = 'delete'; return builder; },
      single: () => execute(true), maybeSingle: () => execute(true),
      then: (resolve, reject) => execute(false).then(resolve, reject),
    };
    async function execute(single) {
      const matches = [...rows.values()].filter((row) => filters.every(([key, value]) => row[key] === value));
      if (operation === 'select') {
        if (range) {
          page += 1;
          events.push(['page', range, filters]);
          if (options.pageError === page) return { error: new Error('page failed') };
          return { data: matches.slice(range[0], range[1] + 1), count: matches.length + (options.changedCount && page > 1 ? 1 : 0), error: null };
        }
        return { data: single ? matches[0] || null : matches, error: null };
      }
      events.push([operation, payload, filters]);
      if (options.writeError) return { error: new Error('write failed') };
      if (operation === 'delete') {
        matches.forEach(row => rows.delete(row.id));
        if (!columns) return { data: null, error: null };
        const data = columns === '*' ? matches : matches.map(row => Object.fromEntries(
          columns.split(',').map(key => [key.trim(), row[key.trim()]]),
        ));
        return { data, error: null };
      }
      const record = operation === 'update' ? matches[0] && { ...matches[0], ...payload } : payload;
      if (!record) return { error: { code: 'PGRST116' } };
      rows.set(record.id, record);
      return { data: record, error: null };
    }
    return builder;
  } };
}

test('pagination loads 1,205 own records in verified batches and excludes other accounts', async () => {
  const own = Array.from({ length: 1205 }, (_, i) => ({ id: String(i), user_id: 'u', occurred_on: '2026-10-01' }));
  const client = fakeClient([...own, { id: 'foreign', user_id: 'other' }]);
  assert.equal((await storage.fetchAllRecords(client, 'u')).length, 1205);
  assert.equal(client.events.filter(([name]) => name === 'page').length, 3);
  await assert.rejects(storage.fetchAllRecords(client, null), /로그인/);
});
test('pagination never exports a partial dataset after failure or count changes', async () => {
  const own = Array.from({ length: 601 }, (_, i) => ({ id: String(i), user_id: 'u' }));
  await assert.rejects(storage.fetchAllRecords(fakeClient(own, { pageError: 2 }), 'u'), /page failed/);
  await assert.rejects(storage.fetchAllRecords(fakeClient(own, { changedCount: true }), 'u'), /변경/);
});

test('a short first page is only a preview and is never returned as a complete snapshot on failure', async () => {
  const own = Array.from({ length: 1101 }, (_, i) => ({ id: String(i), user_id: 'u', occurred_on: '2026-11-25' }));
  const snapshots = [];
  const options = { onFirstPage: rows => snapshots.push(rows) };
  const client = fakeClient(own);
  const all = await storage.fetchAllRecords(client, 'u', options);
  assert.equal(all.length, 1101);
  assert.deepEqual(snapshots.map(rows => rows.length), [40]);
  assert.deepEqual(client.events.map(([, range]) => range), [[0, 39], [40, 539], [540, 1039], [1040, 1539]]);
  await assert.rejects(storage.fetchAllRecords(fakeClient(own, { pageError: 2 }), 'u', options), /page failed/);
  await assert.rejects(storage.fetchAllRecords(fakeClient(own, { changedCount: true }), 'u', options), /변경/);
  assert.deepEqual(snapshots.map(rows => rows.length), [40, 40, 40]);
  const switched = fakeClient(own);
  await assert.rejects(storage.fetchAllRecords(switched, 'u', { ...options, isCurrent: () => false }), /중단/);
  assert.equal(switched.events.length, 1);
  assert.equal(snapshots.length, 3);
  const small = await storage.fetchAllRecords(fakeClient(own.slice(0, 40)), 'u', options);
  assert.equal(small.length, 40);
  assert.equal(snapshots.length, 3);
});

test('search reuses text for the same object but indexes an edited record again, including normalized Korean', () => {
  const index = new WeakMap();
  const old = { id: 'same-id', category_id: 'idea', title: '오늘', data: { memo: '제주도' } };
  const edited = { ...old, data: { memo: '서울' } };
  const query = '제주'.normalize('NFD');
  assert.deepEqual(utils.filterRecords([old], { query }, index), [old]);
  assert.equal(index.has(old), true);
  assert.deepEqual(utils.filterRecords([edited], { query }, index), []);
  assert.deepEqual(utils.filterRecords([edited], { query: '서울' }, index), [edited]);
  assert.equal(index.has(edited), true);
});

const existing = { id: 'r', user_id: 'u', category_id: 'shopping', updated_at: 'old', data: { photos: [{ path: 'u/r/old.jpg' }] } };
const photo = { file: new File(['image'], 'image.jpg', { type: 'image/jpeg' }) };
const params = { userId: 'u', recordId: 'r', categoryId: 'shopping', formData: { store: '매장', productItems: [{ name: '양말', unitPrice: 1000, quantity: 2 }], photos: [photo] } };
test('photo upload failure does not create a record or delete existing photos', async () => {
  const client = fakeClient([existing], { uploadError: new Error('upload failed') });
  await assert.rejects(storage.persistRecord(client, { ...params, existingRecord: existing }), /upload failed/);
  assert.ok(!client.events.some(([name]) => ['insert', 'update', 'removePhotos'].includes(name)));
});
test('save uploads first, then commits DB, then removes replaced photos', async () => {
  const client = fakeClient([existing]);
  const saved = await storage.persistRecord(client, { ...params, existingRecord: existing });
  assert.deepEqual(client.events.map(([name]) => name), ['upload', 'update', 'removePhotos']);
  assert.equal(saved.amount, 2000);
});
test('retries reuse record and photo IDs, never duplicate records', async () => {
  const client = fakeClient();
  const saved = await storage.persistRecord(client, params);
  assert.deepEqual(await storage.persistRecord(client, params), saved);
  assert.equal(client.rows.size, 1);
  assert.deepEqual(client.events.map(([name]) => name), ['upload', 'insert']);
});
test('a resumed new draft cannot overwrite an intervening edit or its pictures', async () => {
  const client = fakeClient();
  const saved = await storage.persistRecord(client, params);
  const changed = { ...saved, updated_at: 'later', data: { ...saved.data, memo: '최근 수정' } };
  client.rows.set('r', changed);
  await assert.rejects(storage.persistRecord(client, params), { code: 'RECORD_CONFLICT' });
  assert.deepEqual(client.events.map(([name]) => name), ['upload', 'insert']);
  assert.deepEqual(client.rows.get('r'), changed);
});
test('DB failure preserves old photos and retries can still use uploads', async () => {
  const client = fakeClient([existing], { writeError: true });
  await assert.rejects(storage.persistRecord(client, { ...params, existingRecord: existing }), /write failed/);
  assert.ok(!client.events.some(([name]) => name === 'removePhotos'));
});
const inTrash = (row = existing) => ({ ...row, category_id: '__trash', data: { record: row } });
test('trash keeps photos private, preserves the original row and only allows a current revision to restore', async () => {
  const row = { ...existing, title: '쇼핑', amount: 15500, rating: 4, occurred_on: '2026-10-03', weather_code: 7,
    created_at: '2026-10-03T00:00:00Z', income_amount: 0, visibility: 'private' };
  const client = fakeClient([row]);
  await assert.rejects(storage.removeRecord(client, 'u', row), /휴지통/);
  await assert.rejects(storage.moveToTrash(client, 'other', row), /소유자/);
  const trash = await storage.moveToTrash(client, 'u', { ...row, photoUrl: 'signed', data: { photos: [
    { ...row.data.photos[0], signedUrl: 'secret', previewUrl: 'blob:temp' },
  ] } });
  assert.deepEqual(client.events.map(([name]) => name), ['update']);
  assert.deepEqual(trash.data.record.data, row.data);
  assert.equal(trash.category_id, '__trash');
  assert.equal(trash.amount, 0);
  assert.equal(trash.title, '');
  assert.equal(trash.visibility, 'private');
  assert.doesNotMatch(JSON.stringify(trash), /signed|secret|blob:/);
  await assert.rejects(storage.moveToTrash(client, 'u', row), { code: 'RECORD_CONFLICT' });
  await assert.rejects(storage.persistRecord(client, params), { code: 'RECORD_CONFLICT' });
  await assert.rejects(storage.restoreFromTrash(client, 'other', trash, []), /소유자/);
  const restored = await storage.restoreFromTrash(client, 'u', trash, []);
  assert.deepEqual({ ...restored, updated_at: row.updated_at }, row);
  await assert.rejects(storage.restoreFromTrash(client, 'u', trash, []), { code: 'RECORD_CONFLICT' });
  await assert.rejects(storage.removeRecord(client, 'u', trash), { code: 'RECORD_CONFLICT' });
  assert.deepEqual(client.rows.get('r'), restored);
  assert.ok(!client.events.some(([name]) => name === 'removePhotos'));
});
test('trash recovery rejects duplicate grants, imported workouts, overselling and foreign photos', async () => {
  const client = fakeClient();
  for (const [category_id, data, reason] of [
    ['annual_leave', { recordType: 'grant', year: 2026 }, /연차/],
    ['workout', { importKey: 'duplicate' }, /운동/],
    ['investment', { symbol: 'A', recordType: 'sell', soldQuantity: 2 }, /보유수량/],
    ['shopping', { photoPath: 'other/r/sample.png' }, /원본/],
  ]) {
    const row = { ...existing, category_id, data };
    await assert.rejects(storage.restoreFromTrash(client, 'u', inTrash(row), [{ ...row, id: 'another' }]), reason);
  }
  assert.deepEqual(client.events, []);
});
test('permanent deletion precedes storage cleanup; failed DB delete never deletes photos', async () => {
  const trashed = inTrash();
  const failed = fakeClient([trashed], { writeError: true });
  await assert.rejects(storage.removeRecord(failed, 'u', trashed), /write failed/);
  assert.deepEqual(failed.events.map(([name]) => name), ['delete']);
  assert.deepEqual(failed.rows.get('r'), trashed);
  const client = fakeClient([trashed]);
  await storage.removeRecord(client, 'u', trashed);
  assert.deepEqual(client.events.map(([name]) => name), ['delete', 'removePhotos']);
  assert.equal(client.rows.size, 0);
  assert.deepEqual(client.events[1][1], ['u/r/old.jpg']);
});
test('delete cleans only the returned row’s own files, including legacy photos, without a client-side fallback', async () => {
  const dbRecord = { ...existing, data: { photoPath: 'u/r/legacy.jpg', photos: [
    { path: 'u/r/legacy.jpg' }, { path: 'u/r/db.jpg' }, null, { path: 'u/another/keep.jpg' }, { path: 'other/r/keep.jpg' },
  ] } };
  const client = fakeClient([inTrash(dbRecord)]);
  await storage.removeRecord(client, 'u', inTrash());
  assert.deepEqual(client.events[1], ['removePhotos', ['u/r/legacy.jpg', 'u/r/db.jpg']]);
  const noPhotos = fakeClient([inTrash({ ...existing, data: {} })]);
  await storage.removeRecord(noPhotos, 'u', inTrash());
  assert.deepEqual(noPhotos.events.map(([name]) => name), ['delete']);
});
test('delete requires the displayed account and revision before touching DB or storage', async () => {
  const client = fakeClient([existing]);
  await assert.rejects(storage.removeRecord(client, 'other', existing), /소유자/);
  await assert.rejects(storage.removeRecord(client, 'u', { ...existing, updated_at: null }), { code: 'RECORD_CONFLICT' });
  await assert.rejects(storage.persistRecord(client, { ...params, existingRecord: { ...existing, updated_at: '' } }), { code: 'RECORD_CONFLICT' });
  assert.deepEqual(client.events, []);
  assert.deepEqual(client.rows.get('r'), existing);
});
test('one conditional delete protects changed, already deleted and other users’ rows and photos', async () => {
  const changed = { ...existing, updated_at: 'newer', data: { photos: [{ path: 'u/r/new.jpg' }] } };
  for (const rows of [[inTrash(changed)], [], [inTrash({ ...existing, user_id: 'other' })], [inTrash({ ...existing, id: 'other' })], [existing]]) {
    const client = fakeClient(rows);
    await assert.rejects(storage.removeRecord(client, 'u', inTrash()), { code: 'RECORD_CONFLICT', message: /다시 불러/ });
    assert.deepEqual([...client.rows.values()], rows);
    assert.deepEqual(client.events, [['delete', undefined, [['id', 'r'], ['user_id', 'u'], ['updated_at', 'old'], ['category_id', '__trash']]]]);
  }
});
test('stale record edits fail rather than overwrite a newer revision', async () => {
  const client = fakeClient([{ ...existing, updated_at: 'newer' }]);
  await assert.rejects(storage.persistRecord(client, { ...params, existingRecord: existing }), { code: 'RECORD_CONFLICT', message: /다른 화면/ });
  assert.equal(client.rows.get('r').updated_at, 'newer');
  assert.ok(!client.events.some(([name]) => name === 'removePhotos'));
});

test('security migration explicitly closes raw cross-user reads and direct friend acceptance', async () => {
  const sql = await readFile(new URL('../supabase/migrations/202610010001_harden_sharing_permissions.sql', import.meta.url), 'utf8');
  assert.match(sql, /as restrictive/);
  assert.match(sql, /revoke insert, update on public.friendships from anon, authenticated/);
  assert.match(sql, /drop policy if exists "records_select_owner_or_shared"/);
  assert.match(sql, /revoke insert, update on public.record_shares/);
});
