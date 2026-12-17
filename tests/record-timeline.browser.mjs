import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const row = (id, category_id, occurred_on, data, created_at = '2026-12-17T08:00:00Z', user_id = 'A') =>
  ({ id, user_id, category_id, occurred_on, created_at, updated_at: created_at, data });
const records = [
  // The first two timestamps sort in the opposite order if compared as strings.
  row('a1', 'dining', '2026-12-17', { restaurant: '첫 식당' }, '2026-12-17T09:30:00+09:00'),
  row('a2', 'video', '2026-12-17', { title: '긴 작품명'.repeat(20) }, '2026-12-17T02:30:00Z'),
  row('a3', 'dining', '2026-12-17', { restaurant: '둘째 식당' }, '2026-12-17T11:30:00+09:00'),
  row('hidden', 'shopping', '2026-12-12', { store: '홈에서 숨긴 쇼핑' }),
  row('month', 'kpass', '2026-11-01', { yearMonth: '2026-11', chargeAmount: 5000 }),
  row('grant', 'annual_leave', '2026-01-01', { year: '2026', recordType: 'grant', grantDays: 12 }),
  row('no-date', 'video', null, { title: '날짜 없는 작품' }),
  row('trash', '__trash', '2026-12-17', {}),
  row('event', '__calendar_event', '2026-12-17', { title: '캘린더 전용', date: '2026-12-17' }),
  row('b1', 'dining', '2026-12-16', { restaurant: '다른 식당' }, '2026-12-16T16:00:00Z', 'B'),
];

const server = await createServer({
  envFile: false, logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5243, strictPort: false, hmr: false },
  plugins: [{
    name: 'isolated-timeline', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        import { useState } from 'react';
        export function useAuth() {
          const [id, switchAccount] = useState('A');
          window.switchAccount = switchAccount;
          return { userId: id, session: { user: { id } }, profile: { display_name: '사용자' + id } };
        }`;
      if (path.endsWith('/src/hooks/useAppSettings.js')) return `
        const settings = { category_order: ['dining', 'video'], hidden_categories: ['shopping'],
          favorite_categories: [], finance_modes: {}, reminder_settings: {} };
        export function useAppSettings() { return { settings }; }`;
      // Keep the real useRecords owner filter and history reset active.
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        import { fakeDatabase } from '/tests/helpers/tcxFixture.mjs';
        export const isSupabaseConfigured = true, SUPABASE_URL = location.origin;
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        export const supabase = window.db = fakeDatabase();
        for (const row of ${JSON.stringify(records)}) supabase.rows.set(row.id, row);`;
    },
  }],
});

let browser, page;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true,
    hasTouch: true, reducedMotion: 'reduce', timezoneId: 'Asia/Seoul', serviceWorkers: 'block' });
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    errors.push('Unexpected network request to ' + url.hostname);
    return route.abort();
  });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(8500);
  await page.clock.setFixedTime(new Date('2026-12-17T10:00:00Z'));
  await page.goto(base);
  const timeline = page.locator('main.record-timeline');
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const nav = name => button(page.locator('.bottom-nav'), name);
  const dialog = name => page.getByRole('dialog', { name, exact: true });
  const ids = () => timeline.locator('.timeline-row').evaluateAll(rows => rows.map(row => row.dataset.recordId));
  const diningFilter = timeline.locator('.timeline-filters [data-category-id="dining"]');
  const open = async () => {
    await nav('카테고리').tap();
    await timeline.getByRole('heading', { name: '기록 모아보기', level: 1 }).waitFor();
    assert.equal(await nav('카테고리').getAttribute('aria-current'), 'page');
    assert.equal(await dialog('전체 카테고리').count(), 0);
  };
  await open();
  await timeline.locator('[data-record-id="no-date"]').waitFor();
  assert.deepEqual(await ids(), ['a3', 'a2', 'a1', 'hidden', 'month', 'grant', 'no-date']);
  assert.deepEqual(await timeline.locator('h2.timeline-date').evaluateAll(nodes => nodes.map(n => n.dataset.period)),
    ['2026-12-17', '2026-12-12', '2026-11', '2026', 'undated']);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    assert.ok(await timeline.evaluate(root => document.documentElement.scrollWidth <= innerWidth
      && [root, ...root.querySelectorAll('.timeline-row, .record-card')].every(el => el.scrollWidth <= el.clientWidth + 1)),
    'Timeline fits ' + width + ' px');
    await page.screenshot({ path: 'test-results/record-timeline-' + width + '.png' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(timeline, '전체 카테고리').tap();
  const categories = dialog('전체 카테고리');
  await categories.getByRole('button', { name: /롤체/ }).waitFor();
  await categories.locator('[data-category-id="dining"]').tap();
  await page.locator('.category-screen').waitFor();
  await page.goBack();
  await timeline.waitFor();
  assert.equal(await categories.count(), 0);
  await nav('빠른 추가').tap();
  await dialog('카테고리 선택').waitFor();
  await page.goBack();
  await dialog('카테고리 선택').waitFor({ state: 'detached' });
  await button(timeline, '뒤로').tap();
  await page.locator('.journal-home').waitFor();
  await open();

  await diningFilter.tap();
  assert.equal(await diningFilter.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await ids(), ['a3', 'a1']);
  await button(timeline, '외식 상세 보기').tap();
  await page.locator('.category-screen').waitFor();
  await page.goBack();
  await timeline.waitFor();
  assert.deepEqual(await ids(), ['a3', 'a1']);
  await button(timeline, '기록 검색').tap();
  const search = dialog('외식 검색');
  await search.getByPlaceholder('검색어').fill('둘째 식당');
  await search.getByRole('status').filter({ hasText: /^1개$/ }).waitFor();
  await page.goBack();
  await search.waitFor({ state: 'detached' });
  await timeline.locator('[data-record-id="a3"] .record-card').tap();
  await dialog('외식 상세').getByRole('heading', { name: '둘째 식당' }).waitFor();
  await page.goBack();
  await dialog('외식 상세').waitFor({ state: 'detached' });
  assert.deepEqual(await ids(), ['a3', 'a1']);

  // An account change while a private detail is open invalidates its back stack.
  await timeline.locator('[data-record-id="a1"] .record-card').tap();
  await dialog('외식 상세').waitFor();
  await page.evaluate(() => window.switchAccount('B'));
  await page.locator('.journal-home').getByText('사용자B님의 기록').waitFor();
  await page.goBack();
  await page.locator('.journal-home').waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await open();
  await timeline.locator('[data-record-id="b1"]').waitFor();
  assert.deepEqual(await ids(), ['b1']);
  assert.doesNotMatch(await timeline.innerText(), /첫 식당|둘째 식당|긴 작품명/);
  await diningFilter.tap();
  await button(timeline, '기록 검색').tap();
  assert.equal(await search.getByPlaceholder('검색어').inputValue(), '');
  assert.equal(await page.evaluate(() => window.db.writes.length), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: mobile record timeline, all categories, occurrence and timestamp order, back navigation, scoped search and owner isolation.');
} catch (error) {
  await page?.screenshot({ path: 'test-results/record-timeline-failure.png' });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
