import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const api = 'https://record-sync.invalid';
const key = 'record-sync-fixture-only';
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { hmr: false, host: '127.0.0.1', port: 5197, strictPort: false },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(api),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify(key),
  },
});

const timestamp = '2026-10-01T00:00:00.000Z';
function row(id, day, title, user_id = 'A') {
  const date = `2026-10-0${day}`;
  return { id, user_id, category_id: 'idea', occurred_on: date, title,
    created_at: timestamp, updated_at: timestamp, data: { date, title } };
}
const photo = row('photo', 1, '사진');
photo.data.photos = [{ path: 'A/photo/sample.jpg' }];
const db = new Map([photo, row('edit', 2, '수정 전'), row('remove', 3, '삭제 전'), row('b', 4, '다른 계정', 'B')]
  .map(record => [record.id, record]));
const errors = [];
const deletedPhotos = [];
let browser, readGate, secondPage;
const ranges = [];
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === new URL(base).origin) return route.continue();
    if (url.origin !== api) return route.abort();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (request.headers().apikey !== key) {
      errors.push('Unexpected API key');
      return route.abort();
    }
    if (url.pathname === '/rest/v1/app_settings') return route.fulfill({ json: [] });
    if (url.pathname === '/storage/v1/object/record-photos' && request.method() === 'DELETE') {
      deletedPhotos.push(...request.postDataJSON().prefixes);
      return route.fulfill({ json: [] });
    }
    if (url.pathname === '/rest/v1/records') {
      const eq = name => url.searchParams.get(name)?.replace(/^eq\./, '');
      const id = eq('id');
      const match = record => record.user_id === eq('user_id') && (!id || id === record.id)
        && (!eq('category_id') || eq('category_id') === record.category_id)
        && (!eq('updated_at') || eq('updated_at') === record.updated_at);
      const matches = [...db.values()].filter(match);
      if (request.method() === 'GET') {
        // Hold the real SELECT snapshot. A list with no mounted previews must make no storage requests.
        const offset = Number(url.searchParams.get('offset') || 0);
        const limit = Number(url.searchParams.get('limit') || matches.length);
        const snapshot = structuredClone(matches.slice(offset, offset + limit));
        if (secondPage && !id && eq('user_id') === 'A') {
          ranges.push([offset, limit, url.searchParams.get('order')]);
          if (offset === 40) await secondPage.promise;
        }
        if (eq('user_id') === 'A' && !id) await readGate.promise;
        return route.fulfill({ json: snapshot, headers: { 'Content-Range': `0-0/${matches.length}`,
          'Access-Control-Expose-Headers': 'Content-Range' } });
      }
      if (request.method() === 'POST') {
        const saved = { ...request.postDataJSON(), created_at: timestamp };
        db.set(saved.id, saved);
        return route.fulfill({ json: saved });
      }
      if (request.method() === 'PATCH' && matches.length === 1) {
        const saved = { ...matches[0], ...request.postDataJSON() };
        db.set(id, saved);
        return route.fulfill({ json: saved });
      }
      if (request.method() === 'PATCH') return route.fulfill({ status: 406, json: { code: 'PGRST116' } });
      if (request.method() === 'DELETE') {
        if (matches.length === 1) db.delete(id);
        return route.fulfill({ json: matches.map(({ id, data }) => ({ id, data })) });
      }
    }
    errors.push(request.method() + ' ' + url.pathname);
    return route.fulfill({ status: 400, json: { message: 'Unexpected mock request' } });
  });

  const waitForRead = () => page.waitForRequest(request => {
    const url = new URL(request.url());
    return request.method() === 'GET' && url.pathname === '/rest/v1/records'
      && url.searchParams.get('user_id') === 'eq.A' && !url.searchParams.has('id');
  });
  async function checkRows(owner, expected) {
    await page.waitForFunction(user => {
      const state = JSON.parse(document.querySelector('[data-testid="hook-state"]').textContent);
      return state.userId === user && !state.loading;
    }, owner);
    const state = JSON.parse(await page.getByTestId('hook-state').textContent());
    assert.equal(state.error, '');
    assert.deepEqual(state.records, expected.map(() => owner));
    assert.deepEqual(await page.evaluate(() => window.recordSync.rows), expected);
  }

  readGate = Promise.withResolvers();
  await Promise.all([waitForRead(), page.goto(base + 'tests/ui.html?hooks')]);
  await page.evaluate(() => window.recordSync.add());
  await page.waitForFunction(() => window.recordSync.rows.some(([id]) => id === 'new'));
  readGate.resolve();
  await checkRows('A', [['new', '신규'], ['remove', '삭제 전'], ['edit', '수정 전'], ['photo', '사진']]);

  // A remote change to an untouched row must also survive the merge.
  photo.title = photo.data.title = '서버 변경';
  readGate = Promise.withResolvers();
  const editing = waitForRead();
  const refresh = page.evaluate(() => window.recordSync.reload());
  await editing;
  await page.evaluate(() => window.recordSync.edit('edit', '수정 후'));
  await page.evaluate(() => window.recordSync.remove('remove'));
  readGate.resolve();
  await refresh;
  await checkRows('A', [['new', '신규'], ['edit', '수정 후'], ['photo', '서버 변경']]);

  // A delete from a stale screen must leave the new revision in place and reload it.
  const newer = row('edit', 2, '다른 화면에서 수정');
  newer.updated_at = '2027-01-01T00:00:00.000Z';
  newer.data.photos = [{ path: 'A/edit/new.jpg' }];
  db.set(newer.id, newer);
  readGate = Promise.withResolvers();
  const reloading = waitForRead();
  const conflict = await page.evaluate(() => window.recordSync.remove('edit').catch(error => error.code));
  assert.equal(conflict, 'RECORD_CONFLICT');
  assert.equal(db.get('edit'), newer);
  await reloading;
  readGate.resolve();
  await checkRows('A', [['new', '신규'], ['edit', '다른 화면에서 수정'], ['photo', '서버 변경']]);
  assert.deepEqual(deletedPhotos, []);

  // Saving and trashing a record must work without signing its private photo.
  await page.evaluate(() => window.recordSync.edit('edit', '수정된 사진 기록'));
  await page.waitForFunction(() => window.recordSync.rows.some(([, title]) => title === '수정된 사진 기록'));
  await page.evaluate(() => window.recordSync.remove('edit'));
  await checkRows('A', [['new', '신규'], ['photo', '서버 변경']]);
  assert.deepEqual(deletedPhotos, []);
  assert.equal(db.get('edit').category_id, '__trash');
  assert.deepEqual(db.get('edit').data.record.data.photos, [{ path: 'A/edit/new.jpg' }]);

  readGate = Promise.withResolvers();
  const switching = waitForRead();
  const lateA = page.evaluate(() => window.recordSync.reload());
  await switching;
  await page.getByRole('button', { name: 'Account B' }).tap();
  await page.waitForFunction(() => window.recordSync.rows.some(([id]) => id === 'b'));
  await checkRows('B', [['b', '다른 계정']]);
  readGate.resolve();
  await lateA;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkRows('B', [['b', '다른 계정']]);

  // A real initial read is short. Hold page two while a visible record is edited.
  db.clear();
  for (let i = 1201; i >= 1; i--) {
    const item = row(String(i).padStart(4, '0'), 3, '메모 ' + i);
    db.set(item.id, item);
  }
  db.set('0000', { ...row('0000', 1, '휴지통'), category_id: '__trash' });
  secondPage = Promise.withResolvers();
  await page.reload();
  await page.waitForFunction(() => window.recordSync?.rows.length === 40);
  const firstPage = await page.evaluate(() => ({ ready: window.recordSync.ready, first: window.recordSync.rows[0] }));
  assert.deepEqual(firstPage, { ready: false, first: ['1201', '메모 1201'] });
  await page.evaluate(() => window.recordSync.edit('1201', '첫 페이지에서 수정'));
  secondPage.resolve();
  await page.waitForFunction(() => window.recordSync.ready && window.recordSync.rows.length === 1201);
  assert.equal(await page.evaluate(() => window.recordSync.rows[0][1]), '첫 페이지에서 수정');
  assert.ok(ranges.every(([, , order]) => order === 'occurred_on.desc,created_at.desc,id.desc'));
  assert.deepEqual(ranges.slice(-4).map(([start, limit]) => [start, limit]), [[0, 40], [40, 500], [540, 500], [1040, 500]]);
  const exported = await page.evaluate(() => window.recordSync.exportRows().then(rows => rows.map(item => item.id)));
  assert.equal(new Set(exported).size, 1201);
  assert.ok(!exported.includes('0000'));
  assert.deepEqual(ranges.slice(-3).map(([start, limit]) => [start, limit]), [[0, 500], [500, 500], [1000, 500]]);
  assert.deepEqual(errors, []);
  console.log('Record sync passed: delayed record snapshots, no eager signing, add, edit, delete, conflict refresh and account switch (mock API only).');
} finally {
  readGate?.resolve();
  secondPage?.resolve();
  await browser?.close();
  await server.close();
}
