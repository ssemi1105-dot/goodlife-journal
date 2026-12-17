import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5207, strictPort: false },
  plugins: [{
    name: 'isolated-record-drafts',
    enforce: 'pre',
    transform(code, id) {
      if (id.replaceAll('\\', '/').endsWith('/tests/ui-fixture.jsx')) {
        return code.replace('<RecordModal key=', '<RecordModal userId={window.draftUser || "fixture"} key=');
      }
    },
    load(id) {
      if (id.replaceAll('\\', '/').endsWith('/src/lib/supabaseClient.js')) return `
        export const SUPABASE_URL = 'https://drafts.invalid', SUPABASE_ANON_KEY = 'fixture';
        export const isSupabaseConfigured = true, SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        export const supabase = { functions: { async invoke(name) {
          if (name !== 'receipt-ocr') throw new Error('Unexpected request');
          return { data: { groups: [
            { date: '2026-05-02', items: [{ name:'수건', finalAmount:900 }] },
            { date: '2026-05-04', items: [{ name:'양말', finalAmount:700 }] },
          ] } };
        } } };`;
    },
  }],
});

async function check(browser, width) {
  const base = server.resolvedUrls.local[0];
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ['data:', 'blob:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ body: '', contentType:'text/css' });
    if (['api.open-meteo.com', 'archive-api.open-meteo.com'].includes(url.hostname)) {
      return route.fulfill({ json: { daily: { weathercode: [0], temperature_2m_max: [23], temperature_2m_min: [15] } } });
    }
    errors.push(url.hostname);
    return route.abort();
  });
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(7000);
  const modal = page.locator('.record-modal');
  const button = name => modal.getByRole('button', { name, exact: true });
  const prompt = modal.locator('.record-draft');
  const submit = modal.locator('button[type=submit]');
  const product = modal.getByPlaceholder('상품명', { exact: true });
  const open = (account = 'fixture') => page.evaluate(id => {
    window.draftUser = id;
    window.fixture.openForm('shopping');
  }, account);
  async function close() {
    await button('닫기').tap();
    await modal.waitFor({ state: 'detached' });
  }
  async function resume() {
    await button('이어쓰기').tap();
    await prompt.waitFor({ state: 'detached' });
  }
  async function expectEmpty() {
    await modal.locator('fieldset:enabled').waitFor({ state: 'attached' });
    assert.equal(await prompt.count(), 0);
    assert.equal(await product.inputValue(), '');
  }
  try {
    await page.goto(base + 'tests/ui.html');
    await page.locator('.journal-home').waitFor();
    await open();
    const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
    const file = { name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
    await modal.locator('summary').filter({ hasText: /^사진$/ }).tap();
    await modal.locator('.photo-uploader input[type=file]').setInputFiles(file);
    await modal.locator('.photo-preview-grid img').waitFor();
    await product.fill('치즈');
    await modal.getByPlaceholder('단가').fill('5200');
    await modal.locator('.record-draft-status').waitFor();
    await page.reload();
    await page.locator('.journal-home').waitFor();
    await open('second');
    await expectEmpty();
    await close();
    await open();
    await prompt.waitFor();
    assert.match(await prompt.innerText(), /사진 1장/);
    assert.ok(await submit.isDisabled());
    await modal.dispatchEvent('submit', { cancelable: true, bubbles: true });
    assert.equal(await page.evaluate(() => window.fixture.attemptIds), undefined);
    assert.equal(await prompt.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    await page.screenshot({ path: 'test-results/record-draft-' + width + '.png' });
    await resume();
    assert.equal(await product.inputValue(), '치즈');
    await page.evaluate(() => { window.fixture.failSave = true; });
    await submit.tap();
    await modal.getByRole('alert').filter({ hasText: '테스트 저장 실패' }).waitFor();
    await close();
    await open();
    await resume();
    await page.evaluate(() => { window.fixture.failSave = false; });
    await submit.tap();
    await modal.waitFor({ state:'detached' });
    const result = await page.evaluate(() => ({
      ids: window.fixture.attemptIds, attachments: window.fixture.attachments, amount: window.fixture.saved.amount,
    }));
    assert.deepEqual(result.ids, [result.ids[0], result.ids[0]]);
    assert.equal(result.amount, 5200);
    assert.ok(result.attachments[0].jpeg);
    await open();
    await expectEmpty();

    // The next order gets a fresh ID. A reload must not resurrect the one already saved.
    await modal.locator('.receipt-ocr-box input[type=file]').setInputFiles(file);
    await modal.locator('.receipt-order').first().tap();
    await close();
    await open();
    await resume();
    assert.equal(await product.inputValue(), '수건');
    await submit.tap();
    await modal.getByText(/마지막 주문을 확인/).waitFor();
    await close();
    await open();
    await resume();
    assert.equal(await product.inputValue(), '양말');
    await submit.tap();
    await modal.waitFor({ state:'detached' });
    const ids = await page.evaluate(() => window.fixture.attemptIds);
    assert.notEqual(ids[2], ids[3]);
    await open();
    await expectEmpty();
    await close();

    // Editing the same record again after a server change must not allow applying the old values.
    const edit = version => page.evaluate(updated_at => {
      window.fixture.records.find(record => record.id === 'meal').updated_at = updated_at;
      window.fixture.editRecord('meal');
    }, version);
    const restaurant = modal.locator('.field').filter({ hasText: /^식당명/ }).locator('input');
    await edit('2026-05-02T00:00:00Z');
    await restaurant.fill('수정 중');
    await close();
    await edit('2026-05-02T00:00:00Z');
    await resume();
    assert.equal(await restaurant.inputValue(), '수정 중');
    await close();
    await edit('2026-05-03T00:00:00Z');
    await prompt.getByText(/원본 기록이 변경/).waitFor();
    assert.equal(await button('이어쓰기').count(), 0);
    await button('임시저장 삭제').tap();
    await button('삭제 확인').tap();
    await prompt.waitFor({ state:'detached' });
    assert.equal(await restaurant.inputValue(), '테스트 식당');
    await close();

    // A stale prompt must not revive the order that another tab just saved.
    await open();
    await product.fill('다른 탭에서 저장할 항목');
    await close();
    await open();
    await prompt.waitFor();
    const other = await context.newPage();
    other.setDefaultTimeout(7000);
    await other.goto(base + 'tests/ui.html');
    await other.locator('.journal-home').waitFor();
    await other.evaluate(() => window.fixture.openForm('shopping'));
    await other.getByRole('button', { name: '이어쓰기' }).tap();
    await other.locator('.record-modal button[type=submit]').tap();
    await other.locator('.record-modal').waitFor({ state: 'detached' });
    await other.close();
    await resume();
    await expectEmpty();
    await close();

    // Local storage failure must not block normal submission.
    await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
    await page.reload();
    await page.locator('.journal-home').waitFor();
    await open();
    await modal.getByRole('alert').filter({ hasText: /임시저장할 수 없어요/ }).waitFor();
    await product.fill('직접 저장');
    await submit.tap();
    await modal.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.fixture.saved.data.productItems[0].name), '직접 저장');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

let browser;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const width of [320, 390]) await check(browser, width);
  console.log('Drafts passed at 320/390px: account, reload, photo, retry, receipt batch, stale edits and discard (mock services).');
} finally {
  await browser?.close();
  await server.close();
}
