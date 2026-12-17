import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import { normalizeReceipt } from '../supabase/functions/receipt-ocr/receipt.mjs';

let server, getReceiptOrders, toGoodlifeFormat, cleanRecordData, deriveRecordColumns;
before(async () => {
  server = await createServer({ envFile: false, server: { middlewareMode: true }, logLevel: 'silent' });
  ({ getReceiptOrders, toGoodlifeFormat } = await server.ssrLoadModule('/src/services/receiptOcrClient.js'));
  ({ cleanRecordData } = await server.ssrLoadModule('/src/services/recordStorage.js'));
  ({ deriveRecordColumns } = await server.ssrLoadModule('/src/utils/recordUtils.js'));
});
after(async () => { await server?.close(); });

const milk = { name: '우유', unitPrice: '2,500원', quantity: '2', discountAmount: '500' };
const one = (...items) => ({ store: '마트', date: '2026-12-03', groups: [{ items }] });

test('identical receipt lines survive OCR, editing and saving as separate purchases', () => {
  const result = normalizeReceipt(one(milk, milk));
  assert.equal(result.groups[0].items.length, 2);
  assert.equal(result.totalAmount, 9000);
  assert.equal(result.discountAmount, 1000);
  const form = toGoodlifeFormat(result);
  assert.equal(form.date, '2026-12-03');
  const saved = cleanRecordData('shopping', form);
  assert.deepEqual(saved.productItems.map(item => item.amount), [4500, 4500]);
  assert.equal(deriveRecordColumns('shopping', saved).amount, 9000);
  const edited = cleanRecordData('shopping', { ...saved, productItems: [{ ...saved.productItems[0], discountAmount: 300 }] });
  assert.equal(edited.discountAmount, 300);
  assert.equal(deriveRecordColumns('shopping', edited).amount, 4700);
});

test('explicit zero, missing unit price, fractional unit price and discounts survive the line item formula', () => {
  const result = normalizeReceipt(one(
    { name: '증정품', unitPrice: 1700, finalAmount: 0, amount: 1700 },
    { name: '세트', unitPrice: 0, quantity: 2, finalAmount: 4200, discountAmount: '-800' },
    { name: '묶음', quantity: 3, finalAmount: 1000 },
    { name: '한 개', unitPrice: null, quantity: '', originalAmount: 1300, discountAmount: 200 },
    { name: '수량 0', quantity: 0, unitPrice: 9900 },
  ));
  const form = toGoodlifeFormat(result);
  assert.equal(form.discountAmount, 2700);
  assert.equal(form.amount, 6300);
  assert.equal(form.productItems[2].unitPrice, 1000 / 3);
  const saved = cleanRecordData('shopping', form);
  assert.deepEqual(saved.productItems.map(item => item.amount), [0, 4200, 1000, 1100, 0]);
  assert.equal(deriveRecordColumns('shopping', saved).amount, form.amount);
});

test('one order day at a time, using the selected groups for date, discounts and totals', () => {
  const result = normalizeReceipt({
    date: '2026-12-19',
    groups: [
      { date: '2026-12-05', items: [milk] },
      { date: '2026-12-08', items: [{ name: '달걀', amount: 6700 }] },
      { date: '2026-12-05', items: [milk] },
    ],
  });
  assert.equal(result.date, '');
  const orders = getReceiptOrders(result);
  assert.deepEqual(orders.map(({ date, indexes, itemCount, amount }) => [date, indexes, itemCount, amount]), [
    ['2026-12-05', [0, 2], 2, 9000],
    ['2026-12-08', [1], 1, 6700],
  ]);
  assert.throws(() => toGoodlifeFormat(result), /주문일/);
  assert.throws(() => toGoodlifeFormat(result, [0, 1]), /주문일/);
  const selected = toGoodlifeFormat({ ...result, date: '2026-12-05' }, orders[1].indexes);
  assert.equal(selected.date, '2026-12-08');
  assert.equal(selected.amount, 6700);
  assert.equal(selected.discountAmount, 0);
  assert.equal(deriveRecordColumns('shopping', cleanRecordData('shopping', selected)).occurred_on, '2026-12-08');
  assert.equal(toGoodlifeFormat(result, orders[0].indexes).discountAmount, 1000);
});

test('ambiguous or impossible dates never inherit a neighboring order date', () => {
  const result = { date: '2026-12-05', groups: [
    { date: '2026-12-05', items: [milk] }, { date: '', items: [milk] }, { date: '2026-02-30', items: [milk] },
  ] };
  assert.deepEqual(getReceiptOrders(result).map(order => order.date), ['2026-12-05', '', '']);
  assert.equal(toGoodlifeFormat(result, [1]).date, '');
  assert.equal(toGoodlifeFormat(result, [2]).date, '');
  assert.throws(() => toGoodlifeFormat(result, [1, 2]), /주문일/);
  assert.throws(() => toGoodlifeFormat(result, []), /상품/);
  assert.throws(() => toGoodlifeFormat(result, [0, 99]), /주문/);
  assert.throws(() => toGoodlifeFormat(one(null, {})), /상품/);
  assert.deepEqual(getReceiptOrders({ groups: null }), []);
});
