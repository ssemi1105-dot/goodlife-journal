import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const api = 'https://photo-test.invalid';
const server = await createServer({
  envFile: false, logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5207, strictPort: false, hmr: false, watch: null },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(api),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('photo-fixture'),
  },
  plugins: [{
    name: 'isolated-record-photos', enforce: 'pre',
    load(id) {
      if (!id.replaceAll('\\', '/').split('?')[0].endsWith('/src/main.jsx')) return;
      return `
        import { StrictMode, useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { RecordPhotoProvider } from '/src/hooks/useRecordPhoto.jsx';
        import RecordCard from '/src/components/RecordCard.jsx';
        import RecordDetailModal from '/src/components/RecordDetailModal.jsx';
        import PhotoUploader from '/src/components/ui/PhotoUploader.jsx';
        import '/src/styles.css';
        import '/src/journal-ui.css';

        function Fixture() {
          const [mode, show] = useState('list');
          const [userId, switchTo] = useState('A');
          const row = id => ({
            user_id: userId, id, category_id: 'idea', occurred_on: '2026-08-01',
            updated_at: '2026-08-01T00:00:00Z', title: id, data: { title: id,
              photos: ['cover', 'second', 'third'].map(name => ({ path: userId + '/' + id + '/' + name })) }
          });
          const album = row('album');
          const card = record => <RecordCard record={record} onOpen={() => show('detail')} />;
          const single = row(mode);
          if (mode === 'invalid') single.data.photos = [{ path: 'other/private/path' }];
          if (mode === 'legacy') single.data.photoPath = userId + '/old.jpg';
          if (mode === 'missing') {
            single.category_id = 'video';
            single.data.tmdbPosterUrl = '${api}/poster';
          }
          window.fixture = { show, switchTo, album };
          return <div className="app-shell journal-ui" data-mode={mode}>
            <RecordPhotoProvider userId={userId}>
              {mode === 'list' ? <>
                {card(album)}{card(row('near'))}{card(album)}
                <div style={{height:'2200px'}} />
                <div id="far">{card(row('far'))}</div>
              </> : mode === 'detail' ? <RecordDetailModal record={album} onClose={() => show('list')} />
                : mode === 'edit' ? <PhotoUploader value={album.data.photos} />
                : mode !== 'empty' ? card(single) : null}
            </RecordPhotoProvider>
          </div>;
        }
        createRoot(document.getElementById('root')).render(<StrictMode><Fixture /></StrictMode>);
      `;
    },
  }],
});

async function check(browser, width) {
  const errors = [], batches = [];
  const context = await browser.newContext({ viewport: { width, height: 810 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const base = server.resolvedUrls.local[0];
  const gate = Promise.withResolvers();
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === new URL(base).origin) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin === api && request.method() === 'OPTIONS') return route.fulfill({ status: 204 });
    if (url.origin === api && request.resourceType() === 'image') return route.fulfill({ contentType: 'image/gif', body: image });
    if (url.origin === api && request.method() === 'POST' && url.pathname === '/storage/v1/object/sign/record-photos') {
      const { paths } = request.postDataJSON();
      batches.push(paths);
      if (paths.some(path => path.includes('/slow/'))) await gate.promise;
      return route.fulfill({ json: paths.map(path => path.includes('/missing/') ? { path, error: 'missing' }
        : { path, signedURL: '/preview/' + path }) });
    }
    errors.push(request.method() + ' ' + url.origin + url.pathname);
    return route.abort();
  });
  const show = mode => page.evaluate(m => window.fixture.show(m), mode);
  const loaded = (selector, count) => page.waitForFunction(([query, expected]) => {
    const images = [...document.querySelectorAll(query)];
    return images.length === expected && images.every(img => img.complete && img.naturalWidth > 0);
  }, [selector, count]);
  const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  try {
    await page.goto(base);
    await loaded('img.record-photo', 3);
    assert.deepEqual(batches.map(paths => paths.slice().sort()), [['A/album/cover', 'A/near/cover']]);
    await page.locator('#far').scrollIntoViewIfNeeded();
    await loaded('#far img', 1);
    assert.deepEqual(batches.at(-1), ['A/far/cover']);
    await page.evaluate(() => window.scrollTo(0, 0));
    await show('detail');
    await loaded('img.detail-photo', 3);
    assert.deepEqual(batches.at(-1).slice().sort(), ['A/album/second', 'A/album/third']);
    await show('edit');
    await loaded('.photo-preview-grid img', 3);
    assert.equal(batches.length, 3, 'the edit view reuses all detail URLs');
    assert.ok(!JSON.stringify(await page.evaluate(() => window.fixture.album)).includes('signedUrl'));
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 3600000;
    });
    await show('detail');
    await loaded('img.detail-photo', 3);
    assert.deepEqual(batches.at(-1).slice().sort(), ['A/album/cover', 'A/album/second', 'A/album/third'], 'expired URLs are renewed');
    await show('legacy');
    await loaded('img.record-photo', 1);
    assert.deepEqual(batches.at(-1), ['A/old.jpg']);
    await show('missing');
    await page.locator('img[src$="/poster"]').waitFor();
    await show('invalid');
    await page.locator('[aria-label="이미지를 불러올 수 없음"]').waitFor();
    assert.ok(!batches.flat().includes('other/private/path'));

    // A late response must never attach to another session or a replacement row.
    const waiting = page.waitForRequest(request => request.method() === 'POST' && request.postData().includes('A/slow/cover'));
    await show('slow');
    await waiting;
    await page.evaluate(() => { window.fixture.switchTo('B'); window.fixture.show('other'); });
    await page.locator('img[src$="B/other/cover"]').waitFor();
    gate.resolve();
    await frame();
    assert.equal(await page.locator('img[src*="/A/"]').count(), 0);
    await page.evaluate(() => { window.fixture.switchTo('A'); window.fixture.show('list'); });
    await loaded('img.record-photo', 3);
    assert.equal(batches.flat().filter(path => path === 'A/album/cover').length, 3, 'sign in again obtains new URLs');
    assert.deepEqual(errors, []);
  } finally {
    gate.resolve();
    await context.close();
  }
}

let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  for (const width of [320, 390]) await check(browser, width);
  console.log('Photos passed at 320/390px: viewport, batching, private album, edit, fallback, stale response, account switch. Mock API only.');
} finally {
  await browser?.close();
  await server.close();
}
