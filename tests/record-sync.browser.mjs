import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const api = 'https://record-sync.invalid';
const key = 'record-sync-fixture-only';
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5197, strictPort: false },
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
const signPath = '/storage/v1/object/sign/record-photos';
const errors = [];
const deletedPhotos = [];
let browser, signGate;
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
    if (url.pathname === signPath) {
      // The SELECT snapshot is already in the hook. Hold all sign requests, including StrictMode repeats.
      await signGate.promise;
      return route.fulfill({ json: request.postDataJSON().paths.map(path => ({ path, signedURL: '/mock/' + path })) });
    }
    if (url.pathname === '/rest/v1/records') {
      const eq = name => url.searchParams.get(name)?.replace(/^eq\./, '');
      const id = eq('id');
      const match = record => record.user_id === eq('user_id') && (!id || id === record.id)
        && (!eq('category_id') || eq('category_id') === record.category_id)
        && (!eq('updated_at') || eq('updated_at') === record.updated_at);
      const matches = [...db.values()].filter(match);
      if (request.method() === 'GET') {
        return route.fulfill({ json: matches, headers: { 'Content-Range': `0-0/${matches.length}`,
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

  const waitForSign = () => page.waitForRequest(request => request.url() === api + signPath && request.method() === 'POST');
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

  signGate = Promise.withResolvers();
  await Promise.all([waitForSign(), page.goto(base + 'tests/ui.html?hooks')]);
  await page.evaluate(() => window.recordSync.add());
  await page.waitForFunction(() => window.recordSync.rows.some(([id]) => id === 'new'));
  signGate.resolve();
  await checkRows('A', [['new', '신규'], ['remove', '삭제 전'], ['edit', '수정 전'], ['photo', '사진']]);

  // A remote change to an untouched row must also survive the merge.
  photo.title = photo.data.title = '서버 변경';
  signGate = Promise.withResolvers();
  const editing = waitForSign();
  const refresh = page.evaluate(() => window.recordSync.reload());
  await editing;
  await page.evaluate(() => window.recordSync.edit('edit', '수정 후'));
  await page.evaluate(() => window.recordSync.remove('remove'));
  signGate.resolve();
  await refresh;
  await checkRows('A', [['new', '신규'], ['edit', '수정 후'], ['photo', '서버 변경']]);

  // A delete from a stale screen must leave the new revision in place and reload it.
  const newer = row('edit', 2, '다른 화면에서 수정');
  newer.updated_at = '2027-01-01T00:00:00.000Z';
  newer.data.photos = [{ path: 'A/edit/new.jpg' }];
  db.set(newer.id, newer);
  signGate = Promise.withResolvers();
  const reloading = waitForSign();
  const conflict = await page.evaluate(() => window.recordSync.remove('edit').catch(error => error.code));
  assert.equal(conflict, 'RECORD_CONFLICT');
  assert.equal(db.get('edit'), newer);
  await reloading;
  signGate.resolve();
  await checkRows('A', [['new', '신규'], ['edit', '다른 화면에서 수정'], ['photo', '서버 변경']]);
  assert.deepEqual(deletedPhotos, []);

  // A late preview after a successful edit must not recreate an already deleted row.
  signGate = Promise.withResolvers();
  const signing = waitForSign();
  const saving = page.evaluate(() => window.recordSync.edit('edit', '미리보기 대기'));
  await signing;
  await page.waitForFunction(() => window.recordSync.rows.some(([, title]) => title === '미리보기 대기'));
  await page.evaluate(() => window.recordSync.remove('edit'));
  signGate.resolve();
  await saving;
  await checkRows('A', [['new', '신규'], ['photo', '서버 변경']]);
  assert.deepEqual(deletedPhotos, []);
  assert.equal(db.get('edit').category_id, '__trash');
  assert.deepEqual(db.get('edit').data.record.data.photos, [{ path: 'A/edit/new.jpg' }]);

  signGate = Promise.withResolvers();
  const switching = waitForSign();
  const lateA = page.evaluate(() => window.recordSync.reload());
  await switching;
  await page.getByRole('button', { name: 'Account B' }).tap();
  await page.waitForFunction(() => window.recordSync.rows.some(([id]) => id === 'b'));
  await checkRows('B', [['b', '다른 계정']]);
  signGate.resolve();
  await lateA;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await checkRows('B', [['b', '다른 계정']]);
  assert.deepEqual(errors, []);
  console.log('Record sync passed: delayed signed URLs, add, edit, delete, conflict refresh and account switch (mock API only).');
} finally {
  signGate?.resolve();
  await browser?.close();
  await server.close();
}
