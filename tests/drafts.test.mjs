import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftFields, draftKey, restoreDraftFields } from '../src/services/recordDrafts.js';

test('drafts separate accounts, new entries, edits, grants and individual market trades', () => {
  const trade = { market: 'KR', symbol: 'ABC', recordType: 'buy' };
  const keys = [
    draftKey('one', 'investment'), draftKey('two', 'investment'), draftKey('one', 'shopping'),
    draftKey('one', 'investment', { user_id: 'one', id: 'A' }),
    draftKey('one', 'investment', { user_id: 'one', id: 'B' }),
    draftKey('one', 'investment', null, trade),
    draftKey('one', 'investment', null, { ...trade, recordType: 'sell' }),
    draftKey('one', 'investment', null, { ...trade, market: 'US' }),
    draftKey('one', 'investment', null, { ...trade, symbol: 'XYZ' }),
    draftKey('one', 'annual_leave', null, { recordType: 'grant', year: 2025 }),
    draftKey('one', 'annual_leave', null, { recordType: 'grant', year: 2026 }),
  ];
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(draftKey('', 'shopping'), null);
  assert.equal(draftKey('two', 'shopping', { user_id: 'one', id: 'A' }), null);
});

test('drafts retain compressed photos but resolve remote previews against the latest record', () => {
  const file = new File(['image'], 'test.jpg', { type: 'image/jpeg' });
  const category = { fields: [{ id: 'photos' }, { id: 'memo' }, { id: 'chart', readOnly: true }] };
  const fields = draftFields(category, {
    memo: '테스트', chart: [1, 2], photo: 'legacy-url', secrets: 'sensitive',
    photos: [{ path: 'A/path', signedUrl: 'old-url' }, { file, previewUrl: 'temp-url' }],
  });
  const encoded = JSON.stringify(fields);
  assert.doesNotMatch(encoded, /url|sensitive|chart/);
  const freshPhoto = { path: 'A/path', signedUrl: 'fresh' };
  const restored = restoreDraftFields({ photos: [freshPhoto] }, fields);
  assert.equal(restored.photos[0], freshPhoto);
  assert.equal(restored.photos[1].file, file);
  assert.equal(restored.memo, '테스트');
  assert.deepEqual(restoreDraftFields({ photos: [] }, fields).photos.map(p => p.file), [file]);
});

test('a resumed sale uses the current position, with the previously entered sale quantity and price', () => {
  const initial = { recordType: 'sell', symbol: 'ABC', avgBuyPrice: 5000, availableQuantity: 8 };
  const restored = restoreDraftFields(initial, {
    recordType: 'sell', symbol: 'ABC', avgBuyPrice: 3000, availableQuantity: 10, soldQuantity: '3', sellPrice: '4000',
  }, true);
  assert.equal(restored.avgBuyPrice, 5000);
  assert.equal(restored.availableQuantity, 8);
  assert.equal(restored.soldQuantity, '3');
  assert.equal(restored.sellPrice, '4000');
  const seed = { ...initial, soldQuantity: 8, sellPrice: 3000 };
  const category = { id: 'investment', fields: Object.keys(seed).filter(id => id !== 'availableQuantity').map(id => ({ id })) };
  assert.deepEqual(draftFields(category, { ...seed, soldQuantity: '3' }, seed), { soldQuantity: '3' });
});

test('drafts preserve automatic and manual modes, zero values and date ranges', () => {
  const category = { fields: [{ id: 'travelPeriod', type: 'dateRange', startId: 'startDate', endId: 'endDate' }, { id: 'krwAmount' }] };
  const data = { startDate: '2026-10-02', endDate: '2026-10-08', travelTotalMode: 'manual', krwAmount: 0, exchangeRate: '10.1' };
  assert.deepEqual(draftFields(category, data), data);
});
