import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { openAllCategories } from './helpers/openAllCategories.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5201, strictPort: false },
  plugins: [{
    name: 'isolated-account-settings', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        import { useState } from 'react';
        export function useAuth() {
          const [id, setId] = useState('A');
          window.account = id;
          window.switchAccount = setId;
          return { userId: id, session: { user: { id } }, profile: { id, display_name: '사용자' + id } };
        }`;
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        import { fakeDatabase } from '/tests/helpers/tcxFixture.mjs';
        export const isSupabaseConfigured = true, SUPABASE_URL = location.origin;
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        const db = fakeDatabase();
        const mock = window.mock = { snapshots: [], pending: [], shares: [], failLoad: true, failShare: true };
        export const supabase = {
          auth: { getSession: async () => ({ data: { session: { user: { id: window.account }, access_token: 'fixture' } } }) },
          from(table) {
            if (table === 'records') return db.from(table);
            const filters = {};
            return {
              select() { return this; },
              eq(key, value) { filters[key] = value; return this; },
              async maybeSingle() {
                if (table !== 'app_settings' || filters.user_id !== window.account) throw Error('Unexpected settings query');
                if (mock.failLoad && filters.user_id === 'B') return { error: Error('offline') };
                const day = filters.user_id === 'A' ? '7' : '9';
                return { data: { user_id: filters.user_id, finance_modes: { __reminder_settings: { salary: { day } } } } };
              },
              then(resolve, reject) {
                if (table !== 'user_share_settings' || filters.user_id !== window.account || filters.category_key !== 'video') {
                  return reject(Error('Unexpected share query'));
                }
                if (mock.failShare && filters.user_id === 'B') return resolve({ error: Error('offline') });
                resolve({ data: [{ category_key: 'video', is_shared: true, allow_friend_compare: false }] });
              },
              upsert(row) {
                if (table === 'user_share_settings') {
                  mock.shares.push([row.user_id, row.category_key, row.is_shared, row.allow_friend_compare]);
                  return { error: null };
                }
                if (table !== 'app_settings') throw Error('Unexpected settings write');
                const reminders = row.finance_modes.__reminder_settings;
                mock.snapshots.push([row.user_id, reminders.salary.day, reminders.savings.day]);
                return new Promise(resolve => mock.pending.push(fail => resolve({ error: fail ? Error('offline') : null })));
              },
            };
          },
        };`;
    },
  }],
});

let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const errors = [];
  await context.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === new URL(base).origin) {
      if (url.pathname === '/functions/v1/google-calendar-connect') {
        if (req.postDataJSON().action !== 'status') errors.push('Unexpected calendar mutation');
        return route.fulfill({ json: { connected: false, configured: false } });
      }
      if (url.pathname !== '/functions/v1/friend-actions') return route.continue();
      if (req.postDataJSON().action !== 'list') errors.push('Unexpected friend mutation');
      return route.fulfill({ json: { friends: [] } });
    }
    if (url.hostname === 'cdn.jsdelivr.net' && req.resourceType() === 'stylesheet') {
      return route.fulfill({ body: '', contentType: 'text/css' });
    }
    errors.push('Unexpected request to ' + url.hostname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const nav = name => page.locator('.bottom-nav').getByRole('button', { name, exact: true }).tap();
  const section = title => page.locator('.settings-section-toggle').filter({ hasText: title });
  const category = title => page.locator('.category-setting-card').filter({ hasText: title });
  const salary = page.getByLabel('월급일');
  const savings = page.getByLabel('적금일');
  const snapshots = () => page.evaluate(() => window.mock.snapshots);
  async function finish(fail = false) {
    await page.waitForFunction(() => window.mock.pending.length > 0);
    assert.equal(await page.evaluate(() => window.mock.pending.length), 1, 'writes must run serially');
    await page.evaluate(flag => window.mock.pending.shift()(flag), fail);
  }
  async function switchAccount(id) {
    await page.evaluate(user => window.switchAccount(user), id);
    await page.locator('.journal-home h1').filter({ hasText: '사용자' + id }).waitFor();
  }

  await page.goto(base);
  await page.getByRole('button', { name: '검색', exact: true }).tap();
  await page.getByPlaceholder('검색어').fill('A의 검색');
  await page.getByRole('button', { name: '닫기' }).tap();
  await openAllCategories(page);
  await page.locator('.category-browser [data-category-id="kpass"]').tap();
  await page.getByRole('button', { name: '추가', exact: true }).tap();
  await page.locator('.record-modal .field').filter({ hasText: '충전비용' }).locator('input').fill('77777');
  await switchAccount('B');
  await page.goBack(); // The previous entry belongs to A's K-pass screen.
  assert.equal(await page.evaluate(() => history.state.view), 'home');
  assert.equal(await page.locator('.record-modal, .category-screen').count(), 0);
  await page.getByRole('button', { name: '검색', exact: true }).tap();
  assert.equal(await page.getByPlaceholder('검색어').inputValue(), '');
  await page.getByRole('button', { name: '닫기' }).tap();

  await nav('설정');
  await section('알림/연동').tap();
  assert.ok(await salary.isDisabled());
  assert.deepEqual(await snapshots(), []);
  await page.evaluate(() => { window.mock.failLoad = false; });
  await page.locator('.sync-error').getByRole('button', { name: '다시 불러오기' }).tap();
  await page.locator('.sync-error').waitFor({ state: 'detached' });
  assert.equal(await salary.inputValue(), '9');
  await salary.fill('2');
  await salary.fill('25');
  await savings.fill('12');
  assert.deepEqual(await snapshots(), [['B', '2', '']]);
  await finish();
  assert.equal(await salary.inputValue(), '25');
  await finish();
  await finish(true);
  await page.getByRole('alert').filter({ hasText: '되돌렸습니다' }).waitFor();
  assert.deepEqual(await snapshots(), [['B', '2', ''], ['B', '25', ''], ['B', '25', '12']]);
  assert.equal(await salary.inputValue(), '25');
  assert.equal(await savings.inputValue(), '');

  await section('알림/연동').tap();
  await section('카테고리 설정').tap();
  await category('쇼핑').tap();
  const dialog = page.locator('.category-option-modal');
  await dialog.waitFor();
  assert.equal(await dialog.locator('.video-comparison').count(), 0);
  await dialog.getByRole('button', { name: '닫기' }).tap();
  await category('영상시청').tap();
  const comparison = dialog.locator('.video-comparison');
  await comparison.getByRole('alert').waitFor();
  assert.equal(await comparison.getByRole('switch').count(), 0);
  await page.evaluate(() => { window.mock.failShare = false; });
  await comparison.getByRole('button', { name: '다시 확인' }).tap();
  const toggle = comparison.getByRole('switch');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await toggle.tap();
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await toggle.tap();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.deepEqual(await page.evaluate(() => window.mock.shares), [['B', 'video', true, true], ['B', 'video', false, false]]);
  await dialog.getByRole('button', { name: '닫기' }).tap();
  await section('카테고리 설정').tap();

  await page.getByPlaceholder('표시 이름').fill('B의 임시 이름');
  await section('친구/공유').tap();
  await page.getByLabel('친구 이메일').fill('b@example.invalid');
  await section('알림/연동').tap();
  await salary.fill('27');
  await salary.fill('28');
  await switchAccount('A');
  await nav('설정');
  assert.equal(await page.getByPlaceholder('표시 이름').inputValue(), '사용자A');
  assert.equal(await section('친구/공유').getAttribute('aria-expanded'), 'false');
  await section('친구/공유').tap();
  assert.equal(await page.getByLabel('친구 이메일').inputValue(), '');
  await section('알림/연동').tap();
  await finish();
  assert.equal(await salary.inputValue(), '7');
  assert.deepEqual((await snapshots()).slice(3), [['B', '27', '']], 'discard queued writes after switching');
  assert.deepEqual(errors, []);
  console.log('Accounts and settings passed: form/history isolation, retry, ordered writes, rollback, video comparison and switching.');
} finally {
  await browser?.close();
  await server.close();
}
