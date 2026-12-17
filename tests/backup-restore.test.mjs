import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let server, prepareBackup, restoreBackup, toExportRecord, cleanRecordData, deriveRecordColumns, RecordCard;
before(async () => {
  server = await createServer({ appType: 'custom', envFile: false, server: { middlewareMode: true }, logLevel: 'silent' });
  ({ prepareBackup, restoreBackup } = await server.ssrLoadModule('/src/services/backupRestore.js'));
  ({ toExportRecord } = await server.ssrLoadModule('/src/components/DataExportPanel.jsx'));
  ({ cleanRecordData } = await server.ssrLoadModule('/src/services/recordStorage.js'));
  ({ deriveRecordColumns } = await server.ssrLoadModule('/src/utils/recordUtils.js'));
  RecordCard = (await server.ssrLoadModule('/src/components/RecordCard.jsx')).default;
});
after(async () => { await server?.close(); });

const owner = 'alice';
const date = '2026-03-04';
const active = () => true;
const row = (category = 'idea', data = { title: '메모' }) => ({
  id: crypto.randomUUID(), user_id: owner, title: '메모', category_id: category,
  occurred_on: date, created_at: date + 'T08:35:01.123456+00:00', amount: 0, income_amount: 0, data,
});
const backup = (...records) => ({ ownerId: owner, schemaVersion: 2, exportType: 'goodlife-journal', records, recordCount: records.length });
const trash = original => ({ ...original, category_id: '__trash', data: { record: original } });
const clientFor = ({ insert, upload } = {}) => {
  const writes = [], uploads = [], removals = [];
  return {
    writes, uploads, removals,
    from(name) {
      assert.equal(name, 'records');
      return { insert(batch) { writes.push(batch); return insert?.(batch) || { error: null }; } };
    },
    storage: { from(bucket) {
      assert.equal(bucket, 'record-photos');
      return {
        upload(path, blob, options) {
          assert.equal(options.upsert, false);
          uploads.push({ path, blob });
          return upload?.(path, blob) || { error: null };
        },
        remove(paths) { removals.push(...paths); return { error: null }; },
      };
    } },
  };
};

test('reject foreign accounts and malformed envelopes, flag legacy JSON, keep preview isolated', async () => {
  const original = row();
  const file = backup(original);
  for (const patch of [{ ownerId: 'bob' }, { ownerId: null }, { schemaVersion: 1 }, { exportType: 'other' }, { recordCount: 0 }]) {
    assert.throws(() => prepareBackup({ ...file, ...patch }, owner, []));
  }
  assert.throws(() => prepareBackup(backup({ ...original, user_id: 'bob' }), owner, []));
  assert.throws(() => prepareBackup(file, owner, [{ ...original, user_id: 'bob' }]));
  delete file.ownerId;
  const plan = prepareBackup(file, owner, []);
  assert.equal(plan.legacy, true);
  const client = clientFor();
  await assert.rejects(restoreBackup(client, 'bob', plan, [], active));
  await assert.rejects(restoreBackup(client, owner, plan, [], () => false));
  assert.deepEqual(client.writes, []);
  original.data.title = 'mutated';
  plan.rows[0].id = 'bogus';
  const result = await restoreBackup(client, owner, plan, [], active);
  assert.deepEqual(result, { restored: 1, skipped: 0 });
  const saved = client.writes[0][0];
  assert.equal(saved.id, original.id);
  assert.equal(saved.data.title, '메모');
  assert.equal(saved.user_id, owner);
  assert.equal(saved.visibility, 'private');
});

test('keep IDs, nested TMDB movie, workout chart, discounts, legacy meal bill and weather through real export and restore', async () => {
  const forms = [
    ['video', { mediaType: '영화', title: { title: '영화', mediaType: 'movie', id: 32, year: '2024',
      genres: ['액션', '모험'], posterUrl: 'https://image.tmdb.org/t/p/w342/movie.jpg', posterPath: '/movie.jpg' } }],
    ['workout', { source: 'tcx', activityName: '산책', activityType: '걷기', durationSeconds: 121, importKey: 'a'.repeat(64),
      chart: { version: 1, method: 'time-bucket-mean', durationSeconds: 121, intervalSeconds: 60, points: [[0, 80, 2, 0], [60, 88, 4, 5]] } }],
    ['shopping', { store: '마트', productItems: [{ name: '우유', quantity: 2, unitPrice: 2500, discountAmount: 500 },
      { name: '우유', quantity: 2, unitPrice: 2500, discountAmount: 500 }, { name: '증정', unitPrice: 1000, discountAmount: 1000 }] }],
    ['overseasTravel', { country: '일본', currency: 'JPY', exchangeRate: 9.5, airfare: 300000, localExpenses: [{ name: '교통', amount: 251 }] }],
  ];
  const original = forms.map(([category, form]) => {
    const data = cleanRecordData(category, { date, ...form });
    return { ...row(category, data), ...deriveRecordColumns(category, data), weather_code: 0, weather_label: '맑음' };
  });
  original.push({ ...row('dining', { menuItems: ['차', '빵'], payRelation: '더치페이', peopleCount: 2 }), amount: 15000 });
  const file = JSON.parse(JSON.stringify(backup(...original.map(toExportRecord))));
  const preview = prepareBackup(file, owner, []);
  assert.equal(preview.invalid, 0);
  const client = clientFor();
  const result = await restoreBackup(client, owner, preview, [], active);
  assert.equal(result.restored, original.length);
  assert.equal(client.writes.length, 1);
  const restored = client.writes[0];
  assert.deepEqual(restored.map(toExportRecord), original.map(toExportRecord));
  for (const record of restored) assert.doesNotThrow(() => renderToStaticMarkup(createElement(RecordCard, { record })));
  assert.equal(restored[2].amount, 9000);
  assert.equal(restored[3].amount, 302385);
  assert.equal(prepareBackup(file, owner, restored).duplicates, original.length);
});

test('reject malformed values before rendering and exclude runtime URLs', async () => {
  const malformed = [
    { ...row(), id: 'bad-id' }, { ...row(), occurred_on: '2026-02-29' },
    { ...row(), amount: {} }, { ...row(), title: [] }, row('__trash'), row('toString'),
    row('shopping', { items: [{ name: {} }] }), row('idea', { title: {}, content: { message: 'untrusted' } }),
    row('video', { title: { title: '영화', genres: [{}] } }), row('video', { title: { title: '영화', year: {} } }),
    row('video', { tmdbTitle: {} }), row('game', { duration: {} }), row('recipe', { ingredients: [{}] }),
    row('dining', { menuItems: [{ name: '국', quantity: {} }] }), row('dining', { startDate: {} }),
    row('dining', { photoPath: 'bob/other.jpg' }), row('dining', { photoPath: 'alice/../other.jpg' }),
    row('idea', JSON.parse('{"__proto__":{"a":"b"}}')),
  ];
  const safe = row('video', { title: { title: '영화', mediaType: 'movie', posterUrl: 'https://unsafe.invalid/fake' }, signedUrl: 'secret' });
  const preview = prepareBackup(backup(...malformed, safe), owner, []);
  assert.equal(preview.invalid, malformed.length);
  const client = clientFor();
  await restoreBackup(client, owner, preview, [], active);
  assert.deepEqual(client.writes[0][0].data, { title: { title: '영화', mediaType: 'movie' } });
});

test('skip duplicate IDs, grants, TCX imports and trash, validate trades without excluding independent records', async () => {
  const prior = row(), inTrash = row(), first = row(), changed = row(), moved = row();
  const grant = row('annual_leave', { recordType: 'grant', grantDays: 16, year: 2026 });
  const workout = row('workout', { date, source: 'tcx', importKey: 'b'.repeat(64) });
  const buy = row('investment', { symbol: 'ABC', recordType: 'buy', quantity: '2', avgBuyPrice: '30' });
  const sell = { ...row('investment', { symbol: 'ABC', recordType: 'sell', soldQuantity: '2', sellPrice: '40' }), occurred_on: '2026-03-05' };
  const unmatched = row('investment', { symbol: 'XYZ', recordType: 'sell', soldQuantity: '1' });
  const current = [prior, trash(inTrash), grant, trash(workout), buy];
  const preview = prepareBackup(backup(first, first, prior, inTrash, changed, moved, sell, unmatched,
    { ...grant, id: crypto.randomUUID() }, { ...workout, id: crypto.randomUUID() }), owner, current);
  assert.deepEqual([preview.total, preview.rows.length, preview.duplicates, preview.trashed, preview.invalid], [10, 4, 3, 2, 1]);
  const client = clientFor();
  // A duplicate was removed and a buy was deleted between preview and confirmation.
  const result = await restoreBackup(client, owner, preview, [changed, trash(moved), trash(buy)], active);
  assert.deepEqual(result, { restored: 1, skipped: 3 });
  assert.deepEqual(client.writes[0].map(r => r.id), [first.id]);
});

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2fkAAAAASUVORK5CYII=';
function photoBackup() {
  const source = row('shopping', { store: '백화점' });
  const path = owner + '/' + source.id + '/img.png';
  source.data.photoPath = path;
  source.data.photos = [{ path, width: 1, height: 1, signedUrl: 'secret' }, { path: 'alice/legacy.png' }];
  return { ...backup(source), photosIncluded: true, photos: [path, 'alice/legacy.png'].map(p => ({
    path: p, type: 'image/png', size: atob(png).length, dataUrl: 'data:image/png;base64,' + png,
  })) };
}

test('embedded photos upload privately once per source path, missing photos never link unknown paths', async () => {
  const file = photoBackup();
  const client = clientFor();
  const plan = prepareBackup(file, owner, []);
  assert.deepEqual([plan.photoCount, plan.missingPhotos], [2, 0]);
  await restoreBackup(client, owner, plan, [], active);
  assert.equal(client.uploads.length, 2);
  const restored = client.writes[0][0];
  assert.equal(restored.data.photoPath, restored.data.photos[0].path);
  assert.equal(restored.data.photos[0].signedUrl, undefined);
  for (const { path, blob } of client.uploads) {
    assert.ok(path.startsWith(owner + '/' + restored.id + '/'));
    assert.ok(!file.photos.some(photo => photo.path === path));
    assert.equal(blob.type, 'image/png');
    assert.equal(blob.size, atob(png).length);
  }
  file.photos = [];
  const missing = prepareBackup(file, owner, []);
  assert.deepEqual([missing.photoCount, missing.missingPhotos], [0, 2]);
  await restoreBackup(client, owner, missing, [], active);
  assert.equal(client.writes[1][0].data.photoPath, null);
  assert.deepEqual(client.writes[1][0].data.photos, []);
  const corrupt = photoBackup();
  corrupt.photos[0].dataUrl = 'data:image/png;base64,PHN2Zz4=';
  assert.throws(() => prepareBackup(corrupt, owner, []));
});

test('failed uploads and rejected inserts clean up only new files, uncertain commits retain files and retry safely', async () => {
  const file = photoBackup();
  const plan = prepareBackup(file, owner, []);
  let calls = 0;
  const failed = clientFor({ upload: () => ++calls === 2 ? { error: { message: 'offline' } } : null });
  await assert.rejects(restoreBackup(failed, owner, plan, [], active), /사진/);
  assert.equal(failed.writes.length, 0);
  assert.deepEqual(failed.removals, [failed.uploads[0].path]);
  const rejected = clientFor({ insert: () => ({ error: { code: '23505' } }) });
  await assert.rejects(restoreBackup(rejected, owner, plan, [], active), /중복/);
  assert.deepEqual(rejected.removals, rejected.uploads.map(item => item.path));
  const lost = clientFor({ insert: () => { throw new Error('offline'); } });
  await assert.rejects(restoreBackup(lost, owner, plan, [], active));
  assert.deepEqual(lost.removals, []);
  assert.deepEqual(await restoreBackup(lost, owner, plan, lost.writes[0], active), { restored: 0, skipped: 1 });
  assert.equal(lost.uploads.length, 2);
});

test('account changes and simultaneous restore attempts cannot write a second batch', async () => {
  const plan = prepareBackup(photoBackup(), owner, []);
  let current = true;
  const client = clientFor({ upload: () => { current = false; } });
  const pending = restoreBackup(client, owner, plan, [], () => current);
  await assert.rejects(restoreBackup(client, owner, plan, [], active));
  await assert.rejects(pending, /계정/);
  assert.equal(client.uploads.length, 1);
  assert.deepEqual(client.writes, []);
});

test('new annual grant during an upload cancels the full batch, cleans new paths and rechecks on retry', async () => {
  const file = photoBackup();
  const grant = row('annual_leave', { recordType: 'grant', grantDays: 14, year: '2026' });
  file.records.push(grant);
  file.recordCount++;
  const plan = prepareBackup(file, owner, []);
  const client = clientFor();
  const concurrent = { ...grant, id: crypto.randomUUID() };
  await assert.rejects(restoreBackup(client, owner, plan, [], active, async () => {
    assert.equal(client.uploads.length, 2);
    return [concurrent];
  }), /기록이 변경/);
  assert.deepEqual(client.writes, []);
  assert.deepEqual(client.removals, client.uploads.map(upload => upload.path));
  const result = await restoreBackup(client, owner, plan, [concurrent], active, async () => [concurrent]);
  assert.deepEqual(result, { restored: 1, skipped: 1 });
  assert.deepEqual(client.writes[0].map(record => record.id), [file.records[0].id]);
});
