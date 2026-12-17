import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5218, strictPort: false, hmr: false },
  plugins: [{
    name: 'isolated-mobile-navigation', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        import { useState } from 'react';
        export function useAuth() {
          const [id, setId] = useState('A');
          window.switchAccount = setId;
          return { userId: id, session: { user: { id } }, profile: { id, display_name: '사용자' + id } };
        }`;
      if (path.endsWith('/src/hooks/useAppSettings.js')) return `
        const settings = { category_order: ['shopping', 'idea'], hidden_categories: [], favorite_categories: ['shopping'],
          finance_modes: {}, reminder_settings: {} };
        export function useAppSettings() { return { settings }; }`;
      if (path.endsWith('/src/hooks/useSharing.js')) return 'export function useSharing() { return { friends: [] }; }';
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        export const isSupabaseConfigured = true, SUPABASE_URL = location.origin, supabase = {};
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';`;
      if (path.endsWith('/src/hooks/useRecords.js')) return `
        import { useState } from 'react';
        import { deriveRecordColumns, todayIso } from '../utils/recordUtils';
        import { cleanRecordData } from '../services/recordStorage';
        function exampleRows(user_id) {
          const date = todayIso();
          window.fixtureDate = date;
          const idea = { id: 'memo', user_id, occurred_on: date, category_id: 'idea', title: '생각 ' + user_id,
            data: { date, title: '생각 ' + user_id } };
          if (user_id === 'B') return [idea];
          const purchases = Array.from({ length: 1200 }, (_, index) => {
            const store = '동네상점 ' + String(index).padStart(4, '0');
            const name = index >= 1040 ? '제주과일' : '전통차';
            const amount = 1000 + index, rating = index % 2 ? 3 : 5;
            const time = new Date(Date.parse(date + 'T12:00:00Z') - index * 1000).toISOString();
            return { id: 'row-' + index, category_id: 'shopping', occurred_on: date, user_id,
              title: store, amount, rating, created_at: time, updated_at: time,
              data: { date, store, rating, productItems: [{ name, quantity: 1, unitPrice: amount, amount }] } };
          });
          return [...purchases, idea];
        }
        export function useRecords(userId) {
          const [records, setRecords] = useState(() => exampleRows(userId));
          const [ready, setReady] = useState(userId !== 'A');
          window.finishLoading = () => setReady(true);
          return { records: ready ? records : records.slice(0, 40), ready, loading: !ready, exportRecords: async () => records,
            async saveRecord(categoryId, fields, existing) {
              const data = cleanRecordData(categoryId, fields);
              const next = { ...existing, data, ...deriveRecordColumns(categoryId, data), updated_at: new Date().toISOString() };
              setRecords(previous => previous.map(row => row.id === existing.id ? next : row));
            },
          };
        }`;
    },
  }],
});

async function checkMobile(browser, width) {
  const base = server.resolvedUrls.local[0];
  const context = await browser.newContext({
    viewport: { width, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce',
    serviceWorkers: 'block', timezoneId: 'Asia/Seoul', deviceScaleFactor: 1,
  });
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net' && route.request().resourceType() === 'stylesheet')
      return route.fulfill({ contentType: 'text/css', body: '' });
    if (['api.open-meteo.com', 'archive-api.open-meteo.com'].includes(url.hostname))
      return route.fulfill({ json: { daily: { weathercode: [0], temperature_2m_max: [23], temperature_2m_min: [15] } } });
    errors.push('Unexpected request to ' + url.hostname);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const home = page.locator('.journal-home');
  const category = page.locator('.category-screen');
  const search = page.locator('.search-modal:visible');
  const list = search.locator('.modal-record-list');
  const cards = list.locator('.record-card');
  const query = search.getByPlaceholder('검색어');
  const detail = dialog('쇼핑 상세');
  const form = page.locator('.record-modal');
  const allRecords = 1201;
  const totalExpense = '1,919,400원';
  async function countResults(count) {
    await page.waitForFunction(expected => {
      const title = document.querySelector('.search-modal .search-result-title');
      return title && Number(title.textContent.replace(/\D/g, '')) === expected;
    }, count);
  }
  async function checkSize(name, node) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
    assert.ok(await node.evaluate(el => el.scrollWidth <= el.clientWidth + 1), name);
    await page.screenshot({ path: 'test-results/mobile-' + name + '-' + width + '.png' });
  }
  try {
    await page.goto(base);
    await home.waitFor();
    const today = await page.evaluate(() => window.fixtureDate);
    await home.locator('.finance-pending').waitFor();
    assert.equal(await home.locator('.journal-finance-values').count(), 0);
    assert.equal(await home.locator('.record-card').count(), 3);
    await home.locator('.search-icon-button').tap();
    await dialog('전체 기록 검색').waitFor();
    assert.match(await search.locator('.search-result-title').textContent(), /전체 조회 중/);
    assert.equal(await cards.count(), 24);
    await query.fill('제주과일');
    await cards.first().waitFor({ state: 'hidden' });
    assert.equal(await list.locator('.empty-text').count(), 0, 'partial results cannot report a false empty state');
    await page.evaluate(() => window.finishLoading());
    await countResults(160);
    await button(search, '초기화').tap();
    await countResults(allRecords);
    assert.equal(await home.locator('.journal-finance-values .expense-text').textContent(), totalExpense);
    assert.match(await home.locator('.journal-finance footer').textContent(), /1,?201건/);
    assert.equal(await cards.count(), 24);
    await query.fill('제주과일');
    await countResults(160); // All matches are outside the first thousand records.
    await search.getByPlaceholder('최소 금액').fill('2060');
    await search.getByPlaceholder('최대 금액').fill('2189');
    const dates = search.locator('input[type=date]');
    await dates.first().fill(today);
    await dates.last().fill(today);
    await search.locator('select').selectOption('4');
    await countResults(65);
    assert.equal(await cards.count(), 24);
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const target = cards.filter({ hasText: '동네상점 1130' });
    await target.waitFor();
    await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const position = await list.evaluate(el => el.scrollTop);
    assert.ok(position > 0);
    await checkSize('search', search);
    async function restored() {
      await dialog('전체 기록 검색').waitFor();
      await countResults(65);
      assert.equal(await query.inputValue(), '제주과일');
      assert.deepEqual(await dates.evaluateAll(nodes => nodes.map(node => node.value)), [today, today]);
      assert.equal(await search.getByPlaceholder('최소 금액').inputValue(), '2060');
      assert.equal(await search.getByPlaceholder('최대 금액').inputValue(), '2189');
      assert.equal(await search.locator('select').inputValue(), '4');
      await page.waitForFunction(top => {
        const el = document.querySelector('.search-modal .modal-record-list');
        return el && Math.abs(el.scrollTop - top) <= 2;
      }, position);
      assert.ok(await cards.count() >= 36);
    }
    await target.tap();
    await detail.waitFor();
    assert.equal(await detail.locator('h2').textContent(), '동네상점 1130');
    assert.equal(await search.count(), 0);
    await page.goBack();
    await restored();
    await page.goForward();
    await detail.waitFor();
    await button(detail, '수정').tap();
    await form.waitFor();
    await page.goBack();
    await detail.waitFor();
    await button(detail, '닫기').tap();
    await restored();

    // Opening the card menu and saving a correction goes straight back to this result set.
    await button(target, '기록 메뉴').tap();
    await page.getByRole('menuitem', { name: '수정' }).tap();
    const store = form.getByPlaceholder(/쿠팡/);
    await store.fill('새상점 1130');
    await button(form, '저장').tap();
    await form.waitFor({ state: 'hidden' });
    await restored();
    await cards.filter({ hasText: '새상점 1130' }).waitFor();
    assert.equal(await target.count(), 0);
    assert.ok(!await page.evaluate(() => JSON.stringify(history.state).includes('제주과일')));
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'hidden' });
    assert.ok(await button(home, '검색').evaluate(node => node === document.activeElement));
    await page.goForward();
    await dialog('전체 기록 검색').waitFor();
    await countResults(65);
    assert.equal(await query.inputValue(), '제주과일');
    await button(search, '초기화').tap();
    await countResults(allRecords);
    assert.equal(await query.inputValue(), '');
    assert.equal(await cards.count(), 24);
    assert.equal(await list.evaluate(el => el.scrollTop), 0);
    await button(search, '닫기').tap();
    await search.waitFor({ state: 'hidden' });

    await home.locator('.journal-favorite-button').filter({ hasText: '쇼핑' }).tap();
    await category.waitFor();
    const categoryCards = category.locator('.record-card');
    assert.equal(await categoryCards.count(), 24);
    assert.deepEqual(await category.locator('.record-category-summary strong').allTextContents(), [totalExpense, totalExpense]);
    await categoryCards.last().scrollIntoViewIfNeeded();
    await categoryCards.nth(30).waitFor();
    assert.ok(await categoryCards.count() < 1200);
    await categoryCards.nth(30).tap();
    await detail.waitFor();
    await page.goBack();
    await detail.waitFor({ state: 'hidden' });
    assert.ok(await categoryCards.count() >= 31);
    await button(category, '검색').tap();
    await dialog('쇼핑 검색').waitFor();
    await countResults(1200);
    await query.fill('새상점 1130');
    await countResults(1);
    await cards.first().tap();
    await detail.waitFor();
    await page.goBack();
    await dialog('쇼핑 검색').waitFor();
    assert.equal(await query.inputValue(), '새상점 1130');
    await checkSize('category-search', search);
    await page.goBack();
    await search.waitFor({ state: 'hidden' });
    await category.waitFor();
    assert.ok(await categoryCards.count() >= 31);

    await button(page.locator('.bottom-nav'), '설정').tap();
    await page.locator('.settings-section-toggle').filter({ hasText: '내 데이터' }).tap();
    const [file] = await Promise.all([
      page.waitForEvent('download'), page.locator('.data-export-action').filter({ hasText: 'JSON' }).tap(),
    ]);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    const backup = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(backup.recordCount, allRecords);
    assert.equal(new Set(backup.records.map(record => record.id)).size, allRecords);
    assert.equal(backup.records.find(row => row.id === 'row-1130').title, '새상점 1130');

    await button(page.locator('.bottom-nav'), '홈').tap();
    await button(home, '검색').tap();
    await query.fill('제주과일');
    await countResults(160);
    await page.evaluate(() => window.switchAccount('B'));
    await home.getByText(/사용자B님의 기록/).waitFor();
    await search.waitFor({ state: 'hidden' });
    await page.goBack();
    await button(home, '검색').tap();
    await countResults(1);
    assert.equal(await query.inputValue(), '');
    assert.match(await list.textContent(), /생각 B/);
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: 'test-results/mobile-failure-' + width + '.png' });
    if (errors.length) console.error(errors);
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
  for (const width of [320, 390]) await checkMobile(browser, width);
  console.log('Mobile navigation passed at 320/390px: 1,201 simulated records, totals and JSON, paging, Korean search, edit and back/forward, account isolation. External network blocked.');
} finally {
  await browser?.close();
  await server.close();
}
