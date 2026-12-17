import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5217, strictPort: false, hmr: false },
  plugins: [{
    name: 'quick-add-fixture', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        export function useAuth() {
          return { userId: 'test', session: { user: { id: 'test' } }, profile: { display_name: '테스트' } };
        }`;
      if (path.endsWith('/src/hooks/useAppSettings.js')) return `
        import { CATEGORIES } from '/src/data/categoryDefinitions';
        const ids = CATEGORIES.map(category => category.id);
        const mode = location.search.slice(1);
        const settings = {
          category_order: ['vehicle', 'idea', 'shopping', 'vehicle', 'not-a-category'],
          hidden_categories: mode === 'hidden' ? ids : ['shopping'],
          favorite_categories: mode ? [] : ['shopping', 'workout', 'video', 'dining'],
          finance_modes: {}, reminder_settings: {},
        };
        window.visible = ids.filter(id => !settings.hidden_categories.includes(id));
        export function useAppSettings() { return { settings }; }`;
      if (path.endsWith('/src/hooks/useRecords.js')) return `
        const records = location.search ? [] : ['shopping', 'dining', 'fishing', 'game', 'game', 'game', 'game', 'dream'].map((category_id, i) => ({
          id: String(i), category_id, user_id: 'test', occurred_on: '2026-11-02',
          created_at: i === 7 ? '2026-12-17' : '2026-12-0' + (9 - i), data: {},
        }));
        export function useRecords() { return { records, ready: true }; }`;
    },
  }],
});

let browser;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const context = await browser.newContext({
    isMobile: true, hasTouch: true, deviceScaleFactor: 1, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/css', body: '' });
    errors.push(url.hostname);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const dialog = page.getByRole('dialog', { name: '카테고리 선택', exact: true });
  const input = dialog.getByLabel('카테고리 검색');
  const trigger = page.locator('.bottom-nav').getByRole('button', { name: '빠른 추가', exact: true });
  const ids = () => dialog.locator('[data-category-id]').evaluateAll(tiles => tiles.map(tile => tile.dataset.categoryId));
  const button = (name) => dialog.getByRole('button', { name, exact: true });
  const selected = (name) => page.getByRole('dialog', { name: name + ' 기록', exact: true });
  const closed = () => dialog.waitFor({ state: 'detached' });
  await page.goto(base);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 });
    await trigger.waitFor();
    const controls = page.locator('.bottom-nav > button');
    assert.equal(await controls.count(), 5);
    assert.ok(await controls.evaluateAll(nodes => nodes.every(node =>
      node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().height >= 44)));
    await page.screenshot({ path: 'test-results/quick-home-' + width + '.png' });
    await trigger.tap();
    await dialog.waitFor();
    assert.equal(await page.locator('.app-shell').evaluate(el => el.inert), true);
    const visible = await page.evaluate(() => window.visible);
    const entries = await ids();
    assert.deepEqual([...entries].sort(), visible.sort());
    assert.deepEqual(entries.slice(0, 8), ['dream', 'dining', 'fishing', 'workout', 'video', 'game', 'vehicle', 'idea']);
    assert.ok(await dialog.evaluate(sheet => sheet.scrollWidth <= sheet.clientWidth + 1
      && [...sheet.querySelectorAll('button')].every(tile =>
        tile.clientWidth >= 44 && tile.clientHeight >= 44 && tile.scrollWidth <= tile.clientWidth + 1)));
    await page.screenshot({ path: 'test-results/quick-add-' + width + '.png' });
    await input.fill('ㅅㅍ');
    assert.deepEqual(await ids(), ['recipe']); // 레시피 includes ㅅㅍ, but hidden 쇼핑 is excluded.
    await input.fill('쇼핑');
    assert.deepEqual(await ids(), []);
    await input.fill('주식');
    assert.deepEqual(await ids(), ['investment']);
    await input.fill('케이 패스');
    assert.deepEqual(await ids(), ['kpass']);
    await input.fill('여행');
    assert.deepEqual(await ids(), ['domesticTravel', 'overseasTravel']);
    await input.press('Enter');
    await dialog.waitFor();
    await button('검색어 지우기').tap();
    assert.deepEqual(await ids(), entries);
    await input.fill('ㅇㄷㄱㄹ');
    assert.deepEqual(await ids(), ['workout']);
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    assert.equal(await dialog.count(), 1, 'Korean text composition must not accidentally select the first result');
    await input.press('Enter');
    await selected('운동기록').waitFor();
    await closed();
    await page.goBack();
    await selected('운동기록').waitFor({ state: 'detached' });
    assert.equal(await dialog.count(), 0, 'closing a new form returns to the original view');
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.journal-add-record').tap();
  await button('닫기').waitFor();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await dialog.locator('[data-category-id]').last().evaluate(el => document.activeElement === el));
  await page.keyboard.press('Tab');
  assert.ok(await button('닫기').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Escape');
  await closed();
  assert.equal(await page.locator('.app-shell').evaluate(el => el.inert), false);

  await page.locator('.journal-favorite-button').filter({ hasText: '운동기록' }).tap();
  await page.locator('.category-screen').waitFor();
  await trigger.tap();
  await button('영상시청').tap();
  await selected('영상시청').waitFor();
  await selected('영상시청').getByLabel('닫기').first().tap();
  await selected('영상시청').waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: '운동기록', exact: true }).waitFor();

  await page.goto(base + '?first');
  await trigger.tap();
  await dialog.waitFor();
  assert.deepEqual((await ids()).slice(0, 2), ['vehicle', 'idea']);
  await page.locator('.quick-add-backdrop').tap({ position: { x: 2, y: 2 } });
  await closed();
  await page.goto(base + '?hidden');
  await trigger.tap();
  await dialog.getByText(/표시할 카테고리가 없습니다/).waitFor();
  assert.deepEqual(await ids(), []);
  await page.goBack();
  await closed();
  // A newly requested screen can be unavailable if a tab predates a deployment.
  await page.goto(base);
  await page.route('**/src/components/SettingsScreen.jsx*', route => route.abort());
  await page.locator('.bottom-nav').getByRole('button', { name: '설정', exact: true }).tap();
  const unavailable = page.getByRole('alert').filter({ hasText: '화면을 불러오지 못했습니다' });
  await unavailable.getByRole('button', { name: '뒤로' }).tap();
  await page.locator('.journal-home').waitFor();
  assert.deepEqual(errors, []);
  console.log('Quick add passed: 320/390/768px, settings order, hidden/empty categories, recent, favorites, Korean initials, shortcuts, focus and history. Production network blocked.');
} finally {
  await browser?.close();
  await server.close();
}
