import assert from 'node:assert/strict';
import test from 'node:test';
import { CATEGORIES } from '../src/data/categoryDefinitions.js';
import { categoryTemplates, prepareEntry, publicData } from '../server/muse/fields.mjs';

const date = '2026-12-17';
const next = '2026-12-18';
const invalid = (id, input, existing) => assert.throws(() => prepareEntry(id, input, existing), { code: 'invalid_input' });
const minimal = {
  video: { title: '영화' }, fishing: { location: '섬' }, dining: { restaurant: '식당' },
  cooking: { dish: '떡' }, exercise: { bodyWeight: 72.5 }, shopping: { store: '가게' },
  meeting: { meetingName: '회식' }, game: { game: '퍼즐' }, dream: { content: '꿈' },
  idea: { title: '초안' }, recipe: { dish: '우동', steps: '끓이기' },
  investment: { recordType: 'watch', symbol: 'ABC' }, hospital: { hospitalName: '의원' },
  salary: { company: '회사' }, delivery: { restaurant: '식당' }, savings: { name: '적금' },
  subscription: { service: '앱' }, kpass: { yearMonth: '2026-12' },
  annual_leave: { recordType: 'use', days: 0.5 }, workMeal: { restaurant: '식당' }, outing: { destination: '공원' },
  domesticTravel: { region: '부산' }, overseasTravel: { country: '미국' },
  vehicle: { vehicleName: '차량', maintenanceType: '주유' }, culture: { eventTitle: '전시', cultureType: '전시' },
  workout: { activityName: '아침 운동' },
};

test('all 26 templates mirror app fields, mark protected fields and accept category-specific drafts', () => {
  const templates = categoryTemplates();
  assert.equal(templates.length, 26);
  assert.deepEqual(templates.map(c => c.id), CATEGORIES.map(c => c.id));
  for (const { id, fields, template } of templates) {
    assert.equal(template.category_id, id);
    assert.deepEqual(Object.keys(template.data), fields.filter(field => field.required).map(field => field.id));
    const input = { date, ...minimal[id] };
    const row = prepareEntry(id, input);
    assert.equal(row.occurred_on, date, id);
    assert.equal(row.category_id, id);
    assert.equal(typeof row.title, 'string');
    assert.ok(row.title);
    for (const field of fields) {
      if (field.required) invalid(id, { ...input, [field.id]: null });
      if (field.readOnly) invalid(id, { ...input, [field.id]: 3 });
    }
  }
  const items = templates.find(t => t.id === 'shopping').fields.find(f => f.id === 'productItems');
  assert.deepEqual(items.fields.map(f => f.id), ['name', 'amount', 'unitPrice', 'quantity', 'discountAmount']);
  items.fields.length = 0;
  invalid('shopping', { date, productItems: [{ user_id: 'other' }] });
});

test('rejects internal categories and unknown, read-only, inherited and nested fields', () => {
  for (const id of ['__calendar_event', '__trash', 'constructor', '__proto__', 'unknown']) invalid(id, { date });
  for (const key of ['user_id', 'id', 'category_id', 'visibility', 'amount', 'photos', 'photoPath', 'weather', 'title', 'updated_at', '__proto__', 'constructor']) {
    invalid('dining', { date, restaurant: '가게', [key]: 'other' });
  }
  for (const input of [null, [], {}, new Date(), Object.create({ date }), { date, restaurant: ['x'] }]) invalid('dining', input);
  for (const line of [{}, null, [], { name: '커피', amount: 1000, url: 'x' }, { name: '커피', user_id: 'other' },
    { name: '커피', quantity: 1.1 }, { amount: 1000, unitPrice: 500 }, { amount: -1 }, { name: { path: 'x' } }]) {
    invalid('dining', { date, restaurant: '식당', menuItems: [line] });
  }
  invalid('shopping', { date, productItems: Array.from({ length: 101 }, () => ({ name: '차' })) });
  invalid('meeting', { date, meetingName: '친구', attendees: [{ name: '친구', id: 'x' }] });
  invalid('fishing', { date, location: '바다', fishingPeriod: { start: date, secret: 'x' } });
});

test('input validation covers real dates, integer and decimal steps, selections, text and conditional requirements', () => {
  for (const patch of [{ date: '2026-02-29' }, { date: '0000-01-01' }, { date: '2026-2-1' }, { date: 123 },
    { meetingName: '   ' }, { memo: 'x'.repeat(4001) }, { memo: 'bad\0text' }, { meetingName: '\ud800' },
    { amount: 1.1 }, { amount: '5000' }, { amount: Infinity }, { amount: NaN }, { amount: -1 }, { amount: 1e20 },
    { rating: -0.5 }, { rating: 4.1 }, { rating: 5.5 }, { attendees: ['나', '나'] }]) {
    invalid('meeting', { date, meetingName: '친구', ...patch });
  }
  invalid('video', { date, title: '제목', detailGenres: ['없는 장르'] });
  invalid('video', { date, title: '제목', episodeStart: 3, episodeEnd: 1 });
  invalid('kpass', { date, yearMonth: '2026-13' });
  invalid('subscription', { date, service: '앱', active: 'false' });
  invalid('subscription', { date, service: '앱', billingDay: 32 });
  invalid('annual_leave', { recordType: 'grant', year: '2026' });
  invalid('annual_leave', { recordType: 'use', date, days: 1.3 });
  invalid('annual_leave', { recordType: 'use', date, days: 1, grantDays: 200 });
  const grant = prepareEntry('annual_leave', { recordType: 'grant', year: '2026', grantDays: 15.5 });
  assert.equal(grant.occurred_on, '2026-01-01');
  assert.equal(prepareEntry('subscription', { date, service: '앱', active: false }).data.active, false);
});

test('entry projections are allowlisted through nested app data and never return storage or integration metadata', () => {
  const hidden = { url: 'private', user_id: 'private', photoPath: 'private', photos: [{ path: 'private' }], token: 'private' };
  assert.deepEqual(publicData('video', { ...hidden, title: { title: '제목', posterUrl: 'private' }, detailGenres: ['액션', hidden] }),
    { title: '제목', detailGenres: ['액션'] });
  assert.deepEqual(publicData('dining', { ...hidden, memo: hidden, menuItems: [{ ...hidden, name: '차', amount: 1000 }] }),
    { menuItems: [{ name: '차', amount: 1000 }] });
  assert.deepEqual(publicData('workout', { ...hidden, chart: hidden, importKey: 'private', distanceMeters: 1200 }), { distanceMeters: 1200 });
  assert.deepEqual(publicData('overseasTravel', { startDate: date, endDate: next, localExpenses: [{ ...hidden, price: 100 }] }),
    { travelPeriod: { start: date, end: next }, localExpenses: [{ amount: 100 }] });
  assert.deepEqual(publicData('__trash', { record: hidden }), {});
});

test('restaurant bills support calculated and fixed shares, legacy totals and split settlement edits', () => {
  const basic = { date, restaurant: '식당', payRelation: '더치페이', peopleCount: 3 };
  const order = prepareEntry('dining', { ...basic, menuItems: [{ name: '정식', unitPrice: 10000, quantity: 3 }], rating: 4.5 });
  assert.deepEqual([order.title, order.amount, order.data.diningTotal, order.rating], ['식당', 10000, 30000, 4.5]);
  assert.equal(prepareEntry('dining', { diningShare: 11000 }, order).amount, 11000);
  assert.equal(prepareEntry('dining', { payRelation: '얻어먹음' }, order).amount, 0);
  assert.equal(prepareEntry('dining', { ...basic, diningTotal: 30000 }).amount, 10000);
  invalid('dining', { ...basic, peopleCount: 1 });
  invalid('dining', { ...basic, peopleCount: undefined });
  invalid('dining', { diningShare: 31000 }, order);
  invalid('dining', { diningTotal: 31000 }, order);
  const old = { ...order, data: { ...basic, menuItems: [{ name: '정식' }], photos: [{ path: 'x' }] }, amount: 30000 };
  const updated = prepareEntry('dining', { memo: '새 메모' }, old);
  assert.deepEqual(updated, { ...old, data: { ...old.data, memo: '새 메모' } });
  assert.equal(prepareEntry('dining', { peopleCount: 2 }, old).amount, 15000);
  assert.equal(prepareEntry('dining', { menuItems: [] }, order).amount, 0);
});

test('delivery, travel, shopping, salary and costs use the same calculations as the app', () => {
  const items = [{ name: '도시락', amount: 8000 }];
  const delivery = prepareEntry('delivery', { date, restaurant: '가게', menuItems: items, deliveryFee: 1500 });
  assert.equal(delivery.amount, 9500);
  const paid = prepareEntry('delivery', { totalAmount: 0 }, delivery);
  assert.equal(paid.amount, 0);
  assert.equal(prepareEntry('delivery', { deliveryTotalMode: 'auto' }, paid).amount, 9500);
  const overseas = { date, country: '일본', currency: 'JPY', localExpenses: [{ name: '점심', amount: 1000, rating: 4 }] };
  invalid('overseasTravel', overseas);
  const trip = prepareEntry('overseasTravel', { ...overseas, exchangeRate: 9.5, airfare: 50000, travelPeriod: { start: date, end: next } });
  assert.equal(trip.amount, 59500);
  assert.equal(trip.data.endDate, next);
  assert.equal(prepareEntry('overseasTravel', { exchangeRate: 9 }, trip).amount, 59000);
  invalid('overseasTravel', { currency: 'USD' }, trip);
  invalid('overseasTravel', { travelPeriod: { start: next, end: date } }, trip);
  const shopping = prepareEntry('shopping', { date, productItems: [
    { name: '과일', quantity: 2, unitPrice: 1500, discountAmount: 1000 }, { name: '빵', quantity: 0, unitPrice: 3000 },
  ] });
  assert.equal(shopping.amount, 2000);
  assert.equal(prepareEntry('hospital', { date, hospitalName: '의원', medicalCost: 12000, insuranceRefund: 5000 }).amount, 7000);
  assert.equal(prepareEntry('salary', { date, company: '회사', salaryBasis: '세전', grossAmount: 3000000, tax: 500000, bonus: true, bonusAmount: 100000 }).income_amount, 2600000);
  assert.equal(prepareEntry('salary', { date, company: '회사', netAmount: 1500000 }).income_amount, 1500000);
  assert.equal(prepareEntry('kpass', { date, yearMonth: '2026-12', chargeAmount: 20000, refundAmount: 4000 }).amount, 16000);
});

test('investment values are recomputed from validated inputs and workouts retain private local metadata', () => {
  const trade = { date, symbol: 'ABC', market: 'US', recordType: 'buy', avgBuyPrice: 10.05, quantity: 2 };
  invalid('investment', { ...trade, buyAmount: 1 });
  invalid('investment', { ...trade, avgBuyPrice: 0 });
  invalid('investment', { ...trade, quantity: 0.00001 });
  invalid('investment', { ...trade, symbol: null });
  invalid('investment', { ...trade, sellPrice: 1000 });
  const purchase = prepareEntry('investment', trade);
  assert.equal(purchase.amount, 20.1);
  assert.equal(prepareEntry('investment', { quantity: 4 }, purchase).data.buyAmount, 40.2);
  const sale = prepareEntry('investment', { date, symbol: 'ABC', recordType: 'sell', soldQuantity: 1, sellPrice: 15 });
  assert.equal(sale.data.sellAmount, 15);
  assert.equal(prepareEntry('investment', { sellDate: next }, sale).occurred_on, next);
  const workout = prepareEntry('workout', { date, activityName: '산책', distanceMeters: 1000, durationSeconds: 600 });
  workout.data.importKey = 'legacy';
  workout.data.chart = { opaque: 1 };
  const changed = prepareEntry('workout', { durationSeconds: 500 }, workout);
  assert.equal(changed.data.averagePaceSeconds, 500);
  assert.deepEqual(changed.data.chart, workout.data.chart);
  assert.equal(changed.data.importKey, 'legacy');
});
