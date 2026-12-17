import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatLocalAmount, travelCosts, travelPayment } from '../src/utils/travelCosts.js';

const trip = {
  airfare: '300000', lodgingCost: '200000', currency: ' jpy ', exchangeRate: '9.5',
  localExpenses: [{ name: '교통', amount: '250', unitPrice: 800 }, { name: '식사', amount: 750 }],
};

test('travel converts the local subtotal once, leaving KRW airfare and lodging unchanged', () => {
  const saved = travelPayment(trip);
  assert.deepEqual(saved, { travelTotalMode: 'auto', krwAmount: 509500, currency: 'JPY', exchangeRate: 9.5 });
  assert.equal(travelPayment({ ...trip, ...saved, exchangeRate: '10' }).krwAmount, 510000);
  assert.equal(travelPayment({ ...trip, ...saved, localExpenses: [] }).krwAmount, 500000);
  assert.equal(travelPayment({ ...trip, currency: 'KRW' }).krwAmount, 501000);
  assert.equal(travelPayment({ airfare: 5000 }).krwAmount, 5000);
});

test('travel preserves decimal prices and rounds half won only after summing the rows', () => {
  const data = { currency: 'USD', exchangeRate: '1300.5', localExpenses: [{ amount: '1.01' }, { amount: '1.01' }] };
  assert.equal(travelPayment(data).krwAmount, 2627);
  assert.equal(travelPayment({ ...data, exchangeRate: 5.625, localExpenses: [{ amount: 0.1 }, { amount: 0.7 }] }).krwAmount, 5);
  assert.equal(formatLocalAmount(1.25, ' usd '), 'USD 1.25');
  assert.equal(formatLocalAmount(1200, 'JPY'), 'JPY 1,200');
  assert.equal(formatLocalAmount(1200, ''), '1,200 (통화 미지정)');
});

test('missing currency or rate never silently combines foreign currency with won', () => {
  for (const exchangeRate of [null, '', 0, '0', -1, '잘못된 값', Infinity]) {
    const data = { ...trip, exchangeRate };
    assert.equal(travelCosts(data).krwAmount, null);
    assert.throws(() => travelPayment(data), /환율/);
  }
  assert.throws(() => travelPayment({ ...trip, currency: '' }), /현지통화/);
  assert.equal(travelPayment({ ...trip, currency: '', krwAmount: 620000 }).krwAmount, 620000);
});

test('manual totals including legacy zero survive later edits unless auto mode is selected', () => {
  for (const krwAmount of [0, 703210]) {
    const saved = travelPayment({ ...trip, krwAmount });
    assert.equal(saved.travelTotalMode, 'manual');
    assert.equal(travelCosts(trip, krwAmount).krwAmount, krwAmount);
    assert.equal(travelPayment({ ...trip, ...saved, airfare: 700000, exchangeRate: '' }).krwAmount, krwAmount);
    assert.equal(travelPayment({ ...trip, ...saved, travelTotalMode: 'auto' }).krwAmount, 509500);
  }
  for (const krwAmount of ['', -10, 999.5, 'invalid']) {
    assert.throws(() => travelPayment({ ...trip, travelTotalMode: 'manual', krwAmount }), /원화 총비용/);
  }
});
