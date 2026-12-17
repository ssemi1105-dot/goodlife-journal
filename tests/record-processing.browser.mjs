import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false,
  logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5198, strictPort: false },
  plugins: [{
    name: 'isolated-record-processing',
    enforce: 'pre',
    load(id) {
      if (id.replaceAll('\\', '/').endsWith('/src/lib/supabaseClient.js')) return `
        export const SUPABASE_URL = 'https://fixture.invalid', SUPABASE_ANON_KEY = 'test';
        export const isSupabaseConfigured = true, SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        export const supabase = { functions: { invoke(name, { body }) {
          if (name !== 'receipt-ocr' || !body.images[0]?.data) throw new Error('Expected a receipt image');
          return new Promise(resolve => { window.resolveReceipt = resolve; });
        } } };`;
    },
  }],
});

async function checkProcessing(browser, width) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const base = server.resolvedUrls.local[0];
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net' && route.request().resourceType() === 'stylesheet') {
      return route.fulfill({ body: '', contentType: 'text/css' });
    }
    if (['api.open-meteo.com', 'archive-api.open-meteo.com'].includes(url.hostname)) {
      return route.fulfill({ json: { daily: { weathercode: [0], temperature_2m_max: [23], temperature_2m_min: [15] } } });
    }
    errors.push(`Unexpected request to ${url.hostname}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const modal = page.locator('.record-modal');
  const submit = modal.locator('button[type="submit"]');
  const photo = modal.locator('.photo-uploader input[type="file"]');
  const receipt = modal.locator('.receipt-ocr-box input[type="file"]');
  const product = modal.getByPlaceholder('상품명', { exact: true });
  const attempts = () => page.evaluate(() => window.fixture.attemptIds?.length ?? 0);

  async function checkBlocked(stage) {
    assert.ok(await submit.isDisabled(), `${stage} must block saving at ${width}px`);
    assert.ok(await photo.isDisabled());
    assert.ok(await receipt.isDisabled());
    await modal.dispatchEvent('submit', { bubbles: true, cancelable: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await attempts(), 0, `${stage} must also guard the submit handler`);
    assert.ok(await modal.isVisible());
  }

  try {
    await page.goto(`${base}tests/ui.html`);
    await page.locator('.journal-home').waitFor();
    await page.evaluate(() => window.fixture.openForm('shopping'));
    await product.fill('수기 입력');
    await modal.getByPlaceholder('단가').fill('7200');
    await modal.locator('.weather-box').getByText(/최고 23/).first().waitFor();
    await modal.locator('summary').filter({ hasText: /^사진$/ }).tap();
    await photo.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('bad image') });
    await modal.locator('.photo-uploader [role="alert"]').waitFor();
    assert.equal(await product.inputValue(), '수기 입력');
    assert.ok(await photo.isEnabled());

    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      const encode = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        HTMLCanvasElement.prototype.toBlob = encode;
        window.finishPhoto = () => encode.apply(this, args);
      };
      return canvas.toDataURL().split(',')[1];
    });
    const file = { name: 'fixture.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
    await photo.setInputFiles(file);
    await page.waitForFunction(() => typeof window.finishPhoto === 'function');
    await checkBlocked('photo compression');
    await page.evaluate(() => window.finishPhoto());
    await modal.locator('.photo-preview-grid img').waitFor();
    assert.ok(await submit.isEnabled());
    await photo.setInputFiles([file, file, file]);
    await modal.getByRole('alert').filter({ hasText: /최대 3장/ }).waitFor();
    assert.equal(await modal.locator('.photo-preview-grid img').count(), 1);

    await receipt.setInputFiles(file);
    await page.waitForFunction(() => typeof window.resolveReceipt === 'function');
    await checkBlocked('receipt recognition');
    assert.ok(await product.isDisabled());
    await modal.locator('.receipt-ocr-box').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `test-results/receipt-processing-${width}.png` });
    await page.evaluate(() => {
      window.resolveReceipt({ error: { message: '모의 인식 실패' } });
      delete window.resolveReceipt;
    });
    await modal.locator('.receipt-ocr-box [role="alert"]').waitFor();
    assert.ok(await product.isEnabled());
    assert.equal(await product.inputValue(), '수기 입력');
    assert.equal(await modal.getByPlaceholder('단가').inputValue(), '7200');
    assert.ok(await submit.isEnabled());

    await receipt.setInputFiles(file);
    await page.waitForFunction(() => typeof window.resolveReceipt === 'function');
    await checkBlocked('receipt retry');
    await page.evaluate(() => window.resolveReceipt({ data: {
      store: '테스트 상점',
      groups: [{ items: [{ name: '인식한 상품', unitPrice: 9000, quantity: 2, discountAmount: 1000 }] }],
    } }));
    await modal.locator('.receipt-ocr-box').getByText(/1개 상품 인식/).waitFor();
    assert.equal(await product.inputValue(), '인식한 상품');
    assert.ok(await submit.isEnabled());
    await submit.tap();
    await modal.waitFor({ state: 'detached' });
    const { saved, attachments } = await page.evaluate(() => ({ saved: window.fixture.saved, attachments: window.fixture.attachments }));
    assert.equal(await attempts(), 1);
    assert.equal(saved.amount, 17000);
    assert.equal(saved.data.productItems[0].name, '인식한 상품');
    assert.equal(attachments.length, 1);
    assert.ok(attachments[0].jpeg && attachments[0].bytes > 0);

    await page.evaluate(() => {
      delete window.resolveReceipt;
      window.fixture.openForm('shopping');
    });
    await product.fill('기존 상품');
    await receipt.setInputFiles(file);
    await page.waitForFunction(() => typeof window.resolveReceipt === 'function');
    await page.evaluate(() => {
      const milk = { name: '우유', unitPrice: 2500, quantity: 1, discountAmount: 500, finalAmount: 2000 };
      window.resolveReceipt({ data: {
        store: '테스트 마트', date: '2026-05-01',
        groups: [
          { date: '2026-05-02', items: [{ name: '수건', finalAmount: 900, quantity: 7 }] },
          { date: '2026-05-04', items: [milk, milk] },
          { date: '2026-05-04', items: [{ name: '사은품', unitPrice: 3000, finalAmount: 0 }] },
        ],
      } });
    });
    const orders = modal.locator('.receipt-order');
    await orders.first().waitFor();
    assert.equal(await orders.count(), 2);
    assert.equal(await product.inputValue(), '기존 상품');
    assert.ok(await submit.isDisabled());
    await modal.dispatchEvent('submit', { bubbles: true, cancelable: true });
    assert.equal(await attempts(), 1);
    await page.screenshot({ path: `test-results/receipt-orders-${width}.png` });
    await orders.filter({ hasText: '2026-05-04' }).tap();
    assert.equal(await product.count(), 3);
    assert.equal(await modal.locator('input[type=date]').inputValue(), '2026-05-04');
    assert.match(await submit.innerText(), /다음 주문/);
    await page.evaluate(() => { window.fixture.failSave = true; });
    await submit.tap();
    await modal.getByRole('alert').filter({ hasText: '테스트 저장 실패' }).waitFor();
    assert.equal(await product.count(), 3);
    await page.evaluate(() => { window.fixture.failSave = false; });
    await submit.tap();
    await modal.getByText(/마지막 주문을 확인/).waitFor();
    const first = await page.evaluate(() => window.fixture.saved);
    assert.equal(first.occurred_on, '2026-05-04');
    assert.equal(first.amount, 4000);
    assert.deepEqual(first.data.productItems.map(item => item.amount), [2000, 2000, 0]);
    assert.equal(await product.inputValue(), '수건');
    await submit.tap();
    await modal.waitFor({ state: 'detached' });
    const second = await page.evaluate(() => window.fixture.saved);
    assert.equal(second.occurred_on, '2026-05-02');
    assert.equal(second.amount, 900);
    assert.notEqual(first.id, second.id);
    assert.deepEqual(await page.evaluate(() => window.fixture.attemptIds.slice(1)), [first.id, first.id, second.id]);
    assert.equal(await page.evaluate(() => window.fixture.records.filter(row => row.category_id === 'shopping').length), 3);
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
  for (const width of [320, 390]) await checkProcessing(browser, width);
  console.log('Photos and receipts passed at 320/390px: recognition retry, same items, multiple dates, zero totals and separate saves.');
} finally {
  await browser?.close();
  await server.close();
}
