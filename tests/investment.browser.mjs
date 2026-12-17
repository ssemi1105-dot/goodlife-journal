import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { openAllCategories } from './helpers/openAllCategories.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false,
  logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5199, strictPort: false },
  plugins: [{
    name: 'isolated-investment',
    enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        const user = { id: 'fixture' };
        export function useAuth() {
          return { userId: user.id, session: { user }, profile: { id: user.id, display_name: '테스트' }, loading: false, isOwner: false };
        }`;
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        import { fakeDatabase } from '/tests/helpers/tcxFixture.mjs';
        export const isSupabaseConfigured = true, SUPABASE_URL = 'https://investment.invalid';
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        export const supabase = window.investmentDb = fakeDatabase();
        const large = location.search === '?large';
        const legacy = location.search === '?legacy';
        const quantity = large ? 8200 : 10, avgBuyPrice = large ? 125900 : 10000, currentPrice = large ? 140100 : 11000;
        const assetName = '가상주식', symbol = '000660', market = 'KR';
        const date = '2026-01-03', timestamp = date + 'T00:00:00.000Z';
        supabase.rows.set('first', {
          id: 'first', user_id: 'fixture', category_id: 'investment', title: assetName,
          occurred_on: date, created_at: timestamp, updated_at: timestamp,
          data: { date, recordType: legacy ? 'holding' : 'buy', investmentType: '국내주식', assetName, symbol, market,
            quantity, avgBuyPrice, currentPrice, buyAmount: avgBuyPrice * quantity, currentAmount: currentPrice * quantity },
        });
        if (legacy) {
          const day = '2025-12-30';
          const common = { user_id: 'fixture', category_id: 'investment', occurred_on: day, created_at: day + 'T07:00:00Z', updated_at: timestamp };
          supabase.rows.set('sold', { ...common, id: 'sold', title: assetName,
            data: { date: day, sellDate: day, recordType: 'sold', symbol, market, assetName, soldQuantity: 3, sellPrice: 12000, avgBuyPrice: 10000 } });
          supabase.rows.set('incomplete', { ...common, id: 'incomplete', title: '', data: { recordType: 'holding' } });
        }
        window.testQuote = currentPrice;
        supabase.functions = { async invoke(name, { body }) {
          if (name === 'kis-proxy' && body.action === 'quote' && body.symbol === symbol && body.market === market) {
            return { data: { currentPrice: window.testQuote } };
          }
          throw new Error('Unexpected mock function');
        } };`;
    },
  }],
});

async function checkInvestment(browser, width, mode = '') {
  const context = await browser.newContext({
    viewport: { width, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
    serviceWorkers: 'block', timezoneId: 'Asia/Seoul',
  });
  const base = server.resolvedUrls.local[0];
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net' && route.request().resourceType() === 'stylesheet') {
      return route.fulfill({ body: '', contentType: 'text/css' });
    }
    errors.push('Unexpected request to ' + url.hostname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const position = page.locator('.investment-position-card');
  const modal = page.locator('.record-modal');
  const field = label => modal.locator('.field').filter({ has: page.locator('span', { hasText: label }) }).locator('input').first();
  const compactText = async locator => (await locator.innerText()).replace(/\s+/g, '');
  async function verifyMood(label) {
    const illustration = page.locator('.stock-valuation .investment-mood-backdrop img');
    await illustration.evaluate(image => image.decode());
    assert.equal(decodeURIComponent(await illustration.getAttribute('src')), '/investment-moods/' + label + '.png');
    const art = await illustration.boundingBox();
    const amount = await page.locator('.stock-valuation > div > strong').boundingBox();
    assert.ok(art.width > 84 && art.x >= amount.x + amount.width - 1, 'keep art clear of the balance');
  }
  async function capture(stage) {
    const overflow = await page.evaluate(() => {
      const nodes = document.querySelectorAll('html, .category-screen, .investment-position-card, .investment-record-list, .record-modal, .record-form-body, .investment-buy-preview');
      return [...nodes].filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className || node.tagName);
    });
    assert.deepEqual(overflow, [], `${stage} overflow at ${width}px: ${overflow.join(', ')}`);
    await page.screenshot({ path: `test-results/investment-${stage}-${width}.png` });
  }
  try {
    await page.goto(base + mode);
    await openAllCategories(page);
    await page.locator('.category-browser [data-category-id="investment"]').tap();
    await position.waitFor();
    assert.match(await position.innerText(), /가상주식/);
    await verifyMood('기쁨');
    if (mode === '?legacy') {
      const readSales = () => page.evaluate(() => window.investmentDb.rows.get('sold'));
      const oldSale = await readSales();
      await position.getByRole('button', { name: /추가 매수/ }).tap();
      await field(/매수단가/).fill('13000');
      await field(/수량/).fill('5');
      const preview = modal.locator('.investment-buy-preview');
      await preview.scrollIntoViewIfNeeded();
      assert.match(await compactText(preview), /예상평단가11,000원.*예상보유수량15주/);
      assert.match(await preview.innerText(), /2025-12-30 매도/);
      await capture('legacy-buy');
      await modal.getByRole('button', { name: '저장', exact: true }).tap();
      await modal.waitFor({ state: 'detached' });
      assert.match(await compactText(position), /15주.*평단가11,000원/);
      assert.deepEqual(await readSales(), oldSale);
      assert.equal(await page.evaluate(() => window.investmentDb.rows.size), 4);
      await capture('legacy-updated');
      await position.getByRole('button', { name: '매도', exact: true }).tap();
      await field(/매도수량/).fill('16');
      await field(/매도가/).fill('12500');
      await modal.getByRole('button', { name: '저장', exact: true }).tap();
      await modal.getByText(/매도 가능한 수량은 15주/).waitFor();
      assert.equal(await page.evaluate(() => window.investmentDb.rows.size), 4);
    } else if (mode === '?large') {
      assert.match(await compactText(page.locator('.category-screen')), /1,148,820,000원/);
      await capture('large');
    } else {
      assert.match(await compactText(position), /평단가10,000원/);
      await capture('account');
      await position.getByRole('button', { name: /추가 매수/ }).tap();
      assert.equal(await page.evaluate(() => JSON.stringify(history.state).includes('가상주식')), false);
      await field(/매수\s*단가/).fill('13000');
      await field(/수량/).fill('5');
      const preview = modal.locator('.investment-buy-preview');
      await preview.scrollIntoViewIfNeeded();
      assert.match(await compactText(preview), /예상평단.*11,000원/);
      await capture('buy');
      await modal.getByRole('button', { name: '저장', exact: true }).tap();
      await modal.waitFor({ state: 'detached' });
      assert.equal(await position.count(), 1);
      assert.match(await compactText(position), /15주/);
      // The test quote also happens to be 11,000. Check the cost label specifically.
      assert.match(await compactText(position), /평단가11,000원/);
      await verifyMood('평온');
      const rows = await page.evaluate(() => [...window.investmentDb.rows.values()].map(({ user_id, data }) => [
        user_id, data.market, data.symbol, data.recordType, Number(data.avgBuyPrice), Number(data.quantity),
      ]));
      assert.deepEqual(rows, [
        ['fixture', 'KR', '000660', 'buy', 10000, 10],
        ['fixture', 'KR', '000660', 'buy', 13000, 5],
      ]);
      await capture('updated');
      await page.locator('button').filter({ hasText: /거래\s*내역/ }).tap();
      const trades = page.locator('.investment-record-list .record-card').filter({ hasText: '가상주식' });
      await trades.nth(1).waitFor();
      assert.equal(await trades.count(), 2);
      await capture('transactions');
      await page.locator('.stock-tabs button').filter({ hasText: '보유종목' }).tap();
      await position.getByRole('button', { name: '매도', exact: true }).tap();
      await field(/매도수량/).fill('5');
      await field(/매도가/).fill('12500');
      await modal.getByRole('button', { name: '저장', exact: true }).tap();
      await modal.waitFor({ state: 'detached' });
      assert.match(await compactText(position), /10주/);
      assert.match(await compactText(position), /평단가11,000원/);
      await position.getByRole('button', { name: /추가 매수/ }).tap();
      await field(/매수단가/).fill('14000');
      await field(/수량/).fill('5');
      assert.match(await compactText(preview), /예상평단.*12,000원/);
      await modal.getByRole('button', { name: '저장', exact: true }).tap();
      await modal.waitFor({ state: 'detached' });
      assert.match(await compactText(position), /평단가12,000원/);
      await verifyMood('우울');
      await page.evaluate(() => { window.testQuote = 7200; });
      await page.getByRole('button', { name: '현재가 새로고침' }).tap();
      await page.locator('.stock-valuation .mood-catastrophe').waitFor();
      await verifyMood('대참사');
      await capture('loss');
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: `test-results/investment-failure-${width}.png` });
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  await mkdir('test-results', { recursive: true });
  await server.listen();
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  for (const width of [320, 390]) {
    await checkInvestment(browser, width);
    await checkInvestment(browser, width, '?large');
    await checkInvestment(browser, width, '?legacy');
  }
  console.log('Investment passed at 320/390px with isolated quotes: additional buy, average cost, separate trades, legacy sale gaps, overselling, large values.');
} finally {
  await browser?.close();
  await server.close();
}
