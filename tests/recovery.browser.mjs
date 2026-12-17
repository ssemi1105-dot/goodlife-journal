import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const api = 'https://recovery-test.invalid';
const key = 'recovery-fixture-only';
const userA = randomUUID(), userB = randomUUID();
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5205, strictPort: false, hmr: false, watch: null },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(api),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(key),
  },
  plugins: [{
    name: 'isolated-recovery', enforce: 'pre',
    load(id) {
      if (!id.replaceAll('\\', '/').split('?')[0].endsWith('/src/main.jsx')) return;
      return `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { useRecords } from '/src/hooks/useRecords.js';
        import SettingsScreen from '/src/components/SettingsScreen.jsx';
        import '/src/styles.css';
        import '/src/journal-ui.css';
        function Fixture() {
          const [userId, switchTo] = useState('${userA}');
          const { records, loading, error, recovery, deleteRecord, exportRecords } = useRecords(userId);
          window.fixture = { userId, switchTo, records, loading, error, trash: recovery.trash,
            remove: id => deleteRecord(records.find(record => record.id === id)) };
          return <div className="app-shell journal-ui">
            <SettingsScreen userId={userId} profile={{ id: userId }} records={records} recovery={recovery}
              settings={{ category_order: [], finance_modes: {}, hidden_categories: [] }} onExportRecords={exportRecords} />
          </div>;
        }
        createRoot(document.getElementById('root')).render(<Fixture />);
      `;
    },
  }],
});

function row(title, user_id = userA) {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return { id: randomUUID(), user_id, category_id: 'idea', title, occurred_on: '2026-01-01',
    created_at: timestamp, updated_at: timestamp, amount: 0, income_amount: 0,
    data: { title, date: '2026-01-01' }, visibility: 'private' };
}

async function checkRecovery(browser, width) {
  const base = server.resolvedUrls.local[0];
  const context = await browser.newContext({
    serviceWorkers: 'block', viewport: { width, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: 'reduce', timezoneId: 'Asia/Seoul',
  });
  const errors = [], deletedPhotos = [], writes = [];
  const keep = row('현재 기록'), photo = row('사진이 있는 기록'), lost = row('백업에서 복원할 기록');
  const foreign = row('다른 계정의 기록', userB);
  const photoPath = userA + '/' + photo.id + '/sample.jpg';
  photo.data.photos = [{ path: photoPath }];
  const db = new Map([keep, photo, lost, foreign].map(record => [record.id, record]));
  let failInsert = false;
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const unexpected = () => {
      errors.push(method + ' ' + url.origin + url.pathname);
      return route.fulfill({ status: 400, json: { message: 'Unexpected mock request' } });
    };
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net' && request.resourceType() === 'stylesheet') {
      return route.fulfill({ body: '', contentType: 'text/css' });
    }
    if (url.origin !== api) return unexpected();
    if (method === 'OPTIONS') return route.fulfill({ status: 204 });
    if (request.headers().apikey !== key) return unexpected();
    if (url.pathname === '/rest/v1/user_share_settings' && method === 'GET') return route.fulfill({ json: [] });
    if (url.pathname === '/storage/v1/object/sign/record-photos') {
      return route.fulfill({ json: request.postDataJSON().paths.map(path => ({ path, signedURL: '/mock/' + path })) });
    }
    if (url.pathname === '/storage/v1/object/record-photos' && method === 'DELETE') {
      deletedPhotos.push(...request.postDataJSON().prefixes);
      return route.fulfill({ json: [] });
    }
    if (url.pathname !== '/rest/v1/records') return unexpected();
    const respond = rows => {
      if (request.headers().accept?.includes('vnd.pgrst.object')) {
        if (rows.length !== 1) return route.fulfill({ status: 406, json: { code: 'PGRST116', message: 'Row changed' } });
        return route.fulfill({ json: rows[0] });
      }
      return route.fulfill({ json: rows, headers: {
        'Content-Range': '0-0/' + rows.length, 'Access-Control-Expose-Headers': 'Content-Range',
      } });
    };
    if (method === 'POST') {
      const rows = [request.postDataJSON()].flat();
      writes.push(method);
      if (rows.some(r => r.user_id !== userA || r.id !== lost.id || db.has(r.id)) || url.searchParams.has('on_conflict')) return unexpected();
      if (failInsert) {
        failInsert = false;
        return route.fulfill({ status: 400, json: { message: '테스트 복원 실패' } });
      }
      rows.forEach(r => db.set(r.id, r));
      return respond(rows);
    }
    const eq = field => url.searchParams.get(field)?.replace(/^eq\./, '');
    if (![userA, userB].includes(eq('user_id'))) return unexpected();
    const matches = [...db.values()].filter(r => ['id', 'user_id', 'category_id', 'updated_at']
      .every(field => !eq(field) || r[field] === eq(field)));
    if (method === 'GET') return respond(matches);
    if (!eq('id') || !eq('updated_at') || !eq('category_id') || eq('user_id') !== userA) return unexpected();
    writes.push(method);
    if (method === 'PATCH') {
      const rows = matches.map(record => ({ ...record, ...request.postDataJSON() }));
      rows.forEach(r => db.set(r.id, r));
      return respond(rows);
    }
    if (method === 'DELETE' && eq('category_id') === '__trash') {
      matches.forEach(r => db.delete(r.id));
      return respond(matches.map(({ id, data }) => ({ id, data })));
    }
    return unexpected();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const panel = page.locator('.recovery-panel');
  const myData = page.locator('.data-settings-panel .settings-section-toggle');
  const button = name => panel.getByRole('button', { name });
  const trash = button(/^휴지통/);
  const item = panel.locator('.recovery-item').filter({ hasText: photo.title });
  const purge = item.getByRole('button', { name: '영구 삭제' });
  const preview = panel.locator('.recovery-preview');
  const restore = preview.getByRole('button', { name: '기록 복원' });
  const removePhoto = () => page.evaluate(id => window.fixture.remove(id), photo.id);
  const switchTo = id => page.evaluate(user => window.fixture.switchTo(user), id);
  const upload = backup => panel.locator('input[type=file]').setInputFiles({
    name: 'goodlife.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  });
  async function verifyRows(userId, active, deleted) {
    await page.waitForFunction(([owner, count, trashCount]) => {
      const state = window.fixture;
      return state?.userId === owner && !state.loading && state.records.length === count && state.trash.length === trashCount;
    }, [userId, active.length, deleted.length]);
    const state = await page.evaluate(() => {
      const { error, records, trash } = window.fixture;
      return { error, records, trash };
    });
    assert.equal(state.error, '');
    assert.deepEqual(state.records.map(r => r.id).sort(), active.map(r => r.id).sort());
    assert.deepEqual(state.trash.map(r => r.id).sort(), deleted.map(r => r.id).sort());
    assert.ok([...state.records, ...state.trash].every(r => r.user_id === userId));
  }
  async function download() {
    const [file] = await Promise.all([
      page.waitForEvent('download'), page.locator('.data-export-action').filter({ hasText: 'JSON' }).tap(),
    ]);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  async function screenshot(name) {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, name + ' overflow');
    await page.screenshot({ path: 'test-results/recovery-' + name + '-' + width + '.png', fullPage: true });
  }
  try {
    await page.goto(base);
    await verifyRows(userA, [keep, photo, lost], []);
    await myData.tap();
    const backup = await download();
    assert.equal(backup.ownerId, userA);
    assert.equal(backup.recordCount, 3);
    await removePhoto();
    await verifyRows(userA, [keep, lost], [photo]);
    assert.equal(db.get(photo.id).category_id, '__trash');
    assert.deepEqual(db.get(photo.id).data.record.data.photos, photo.data.photos);
    assert.deepEqual(deletedPhotos, []);
    const activeBackup = await download();
    assert.equal(activeBackup.recordCount, 2);
    assert.ok(!activeBackup.records.some(record => record.id === photo.id));

    // Simulate a missing row and a newer version of a row that must never be overwritten.
    db.delete(lost.id);
    db.set(keep.id, { ...keep, title: '서버에서 고친 제목' });
    await page.reload();
    await verifyRows(userA, [keep], [photo]);
    await trash.tap();
    await item.waitFor();
    await screenshot('trash');
    await upload(backup);
    await restore.waitFor();
    const counts = (await preview.innerText()).replace(/\s+/g, '');
    for (const expected of ['복원가능1건', '중복1건', '휴지통1건', '제외0건']) assert.ok(counts.includes(expected), counts);
    await screenshot('preview');
    assert.deepEqual(writes, ['PATCH']);
    await button(/복원 취소/).tap();
    await restore.waitFor({ state: 'hidden' });
    assert.deepEqual(writes, ['PATCH']);

    // A preview belongs to the current account. A different user cannot import that backup.
    await upload(backup);
    await restore.waitFor();
    await switchTo(userB);
    await verifyRows(userB, [foreign], []);
    await myData.tap();
    assert.equal(await restore.count(), 0);
    await trash.tap();
    assert.equal(await item.count(), 0);
    await upload(backup);
    await panel.getByRole('alert').waitFor();
    assert.equal(await restore.count(), 0);
    assert.deepEqual(writes, ['PATCH']);

    await switchTo(userA);
    await verifyRows(userA, [keep], [photo]);
    // Old v2 files omit the owner; a path-only photo must not become a live storage link.
    const legacy = structuredClone(backup);
    delete legacy.ownerId;
    legacy.records.find(record => record.id === lost.id).data.photos = [{ path: userA + '/' + lost.id + '/old.jpg' }];
    await upload(legacy);
    const warning = preview.locator('.recovery-warning');
    await warning.waitFor();
    assert.match(await warning.innerText(), /계정 정보가 없는/);
    assert.match(await warning.innerText(), /원본 사진 1장/);
    assert.ok(await restore.isDisabled());
    await warning.getByRole('checkbox').check();
    assert.ok(await restore.isEnabled());
    await button(/복원 취소/).tap();
    assert.deepEqual(writes, ['PATCH']);

    await upload(backup);
    failInsert = true;
    await restore.tap();
    await panel.getByRole('alert').waitFor();
    assert.equal(db.has(lost.id), false);
    await restore.tap();
    await panel.getByText('기록 1건을 복원했습니다.').waitFor();
    await preview.waitFor({ state: 'hidden' });
    await verifyRows(userA, [keep, lost], [photo]);
    assert.equal(db.get(keep.id).title, '서버에서 고친 제목');
    assert.deepEqual(db.get(lost.id).data, lost.data);
    assert.deepEqual(writes, ['PATCH', 'POST', 'POST']);

    await upload(backup);
    await restore.waitFor();
    assert.ok(await restore.isDisabled());
    assert.match(await preview.innerText(), /중복 2건/);
    await button(/복원 취소/).tap();
    await trash.tap();
    await item.getByRole('button', { name: '복구' }).tap();
    await verifyRows(userA, [keep, lost, photo], []);
    assert.deepEqual(db.get(photo.id).data.photos, photo.data.photos);
    assert.deepEqual(deletedPhotos, []);
    await removePhoto();
    await verifyRows(userA, [keep, lost], [photo]);
    page.once('dialog', dialog => dialog.dismiss());
    await purge.tap();
    assert.equal(db.get(photo.id).category_id, '__trash');
    assert.deepEqual(deletedPhotos, []);
    page.once('dialog', dialog => dialog.accept());
    await purge.tap();
    await verifyRows(userA, [keep, lost], []);
    assert.equal(db.has(photo.id), false);
    assert.deepEqual(deletedPhotos, [photoPath]);
    assert.deepEqual(db.get(foreign.id), foreign);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(errors, writes, await panel.innerText({ timeout: 1000 }).catch(() => 'No recovery panel'));
    await page.screenshot({ path: 'test-results/recovery-failure-' + width + '.png', fullPage: true });
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const width of [320, 390]) await checkRecovery(browser, width);
  console.log('Recovery passed at 320/390px: private trash, restore, purge, export, backup preview, cancel, retry and account switch. Mock API only.');
} finally {
  await browser?.close();
  await server.close();
}
