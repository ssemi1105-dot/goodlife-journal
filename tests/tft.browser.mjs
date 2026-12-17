import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import { openAllCategories } from './helpers/openAllCategories.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const now = '2026-12-17T01:30:00Z';
const rows = [
  { match_id: 'KR_101', queue_id: 1100, placement: 1, played_at: '2026-12-17T01:00:00Z' },
  { match_id: 'KR_102', queue_id: 1090, placement: 4, played_at: '2026-12-16T16:00:00Z' },
  { match_id: 'KR_103', queue_id: 1100, placement: 5, played_at: '2026-12-16T15:00:00Z' },
  { match_id: 'KR_104', queue_id: 1100, placement: 8, played_at: '2026-12-16T14:59:59Z' },
];
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5242, strictPort: false, hmr: false },
  plugins: [{
    name: 'local-tft-fixture', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        import { useState } from 'react';
        export function useAuth() {
          const [id, setId] = useState('A');
          window.switchAccount = setId;
          window.fixtureUser = id;
          return { userId: id, session: { user: { id } }, profile: { id, display_name: '사용자' + id } };
        }`;
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        import { fakeDatabase } from '/tests/helpers/tcxFixture.mjs';
        export const isSupabaseConfigured = true, SUPABASE_URL = location.origin;
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        const db = window.db = fakeDatabase();
        export const supabase = {
          auth: { getSession: async () => ({ data: { session: {
            user: { id: window.fixtureUser }, access_token: 'local-' + window.fixtureUser
          } } }) },
          from(table) {
            if (table !== 'app_settings') return db.from(table);
            return { select(){return this;}, eq(){return this;},
              async maybeSingle(){return {data: {user_id: window.fixtureUser, finance_modes: {}}};},
              async upsert(){return {error:null};} };
          }
        };`;
    },
  }],
});

let browser, page;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true, channel: 'msedge' });
  const context = await browser.newContext({ viewport: { width: 375, height: 844 }, isMobile: true, hasTouch: true,
    timezoneId: 'Asia/Seoul', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const errors = [], calls = [];
  let ready = false;
  const accounts = { A: { profile: null, matches: [] }, B: { profile: null, matches: [] } };
  await context.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/css', body: '' });
    if (['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.origin !== new URL(base).origin) {
      errors.push('Unexpected network request to ' + url.hostname);
      return route.abort();
    }
    if (url.pathname === '/functions/v1/friend-actions') return route.fulfill({ json: { friends: [] } });
    if (url.pathname === '/functions/v1/google-calendar-connect') {
      if (req.postDataJSON().action !== 'status') errors.push('Unexpected Google calendar operation');
      return route.fulfill({ json: { connected: false, configured: true } });
    }
    if (url.pathname !== '/functions/v1/tft-history') return route.continue();
    const id = /^Bearer local-([AB])$/.exec(req.headers().authorization)?.[1];
    const state = accounts[id];
    if (!state || req.method() !== 'POST') {
      errors.push('Missing or invalid fixture authentication');
      return route.fulfill({ status: 401, json: { error: 'unauthorized' } });
    }
    const body = req.postDataJSON();
    calls.push({ id, body });
    if (body.action === 'save') {
      state.profile = { game_name: body.gameName, tag_line: body.tagLine,
        calendar_enabled: false, last_synced_at: null, next_start: null };
    } else if (body.action === 'calendar' && state.profile) {
      state.profile.calendar_enabled = body.enabled;
    } else if (body.action === 'sync' && ready && state.profile) {
      state.profile.last_synced_at = now;
      state.profile.next_start = body.older ? null : 15;
      state.matches = body.older ? rows : rows.slice(0, 3);
    } else if (body.action !== 'status') {
      errors.push('Unexpected TFT operation ' + body.action);
      return route.fulfill({ status: 400, json: { error: 'invalid' } });
    }
    return route.fulfill({ json: { ...state, ready, retryAfter: body.action === 'sync' && !body.older ? 30 : 0 } });
  });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date(now));
  page.on('pageerror', error => errors.push(error.message));
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const nav = name => button(name, page.locator('.bottom-nav')).tap();
  const openTft = async () => {
    const categories = await openAllCategories(page);
    await categories.getByRole('button', { name: /롤체/ }).tap();
    await page.getByRole('heading', { name: '롤체 전적', exact: true }).waitFor();
  };
  const switchAccount = async id => {
    await page.evaluate(user => window.switchAccount(user), id);
    await page.locator('.journal-home').getByText('사용자' + id + '님의 기록').waitFor();
  };
  const screen = page.locator('.tft-screen');
  const toggle = screen.getByRole('switch', { name: '캘린더 동기화' });
  const active = screen.locator('[role=switch][aria-checked=true]');
  const calendarEntry = page.locator('.calendar-tft-day');
  const capture = async (locator, name) => {
    const overflow = await locator.evaluate(root => [root, ...root.querySelectorAll('button, input, .tft-card, summary')]
      .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className));
    assert.deepEqual(overflow, [], '375px overflow in ' + name);
    await page.screenshot({ path: 'test-results/tft-' + name + '.png' });
  };
  const syncs = () => calls.filter(call => call.body.action === 'sync');

  await page.goto(base);
  await openTft();
  await screen.getByText('Riot API 연결 대기 중').waitFor();
  await capture(screen, 'setup');
  await screen.getByLabel('게임 이름').fill('테스트 닉네임');
  await screen.getByLabel('태그').fill('KR');
  assert.ok(await button('Riot ID 저장').isDisabled());
  await screen.getByLabel('태그').fill('#KR1');
  await button('Riot ID 저장').tap();
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.equal(await button('전적 동기화').count(), 0);
  assert.deepEqual(calls.find(call => call.body.action === 'save'),
    { id: 'A', body: { action: 'save', gameName: '테스트 닉네임', tagLine: 'KR1' } });

  ready = true;
  await button('저장된 전적 새로고침').tap();
  await button('전적 동기화').waitFor();
  assert.equal(syncs().length, 0, 'saving an ID does not authorize the first sync');
  await button('전적 동기화').tap();
  const latest = screen.locator('.tft-day').first();
  await latest.waitFor();
  assert.match(await latest.innerText(), /순방 2회 · 탈락 1회 · 1위 1회/);
  assert.match(await screen.innerText(), /순방률 67%/);
  assert.equal(await button('Riot ID 수정').count(), 0);
  await latest.locator('summary').tap();
  assert.deepEqual(await latest.locator('li time').allTextContents(), ['10:00', '01:00', '00:00']);
  assert.match(await latest.locator('li').nth(1).innerText(), /일반/);
  assert.ok(await button('전적 동기화').isDisabled());
  assert.ok(await button('이전 전적 불러오기 · 30초').isDisabled());
  await page.clock.setFixedTime(new Date(Date.parse(now) + 31000));
  await button('이전 전적 불러오기').tap();
  await screen.locator('.tft-day').nth(1).waitFor();
  assert.equal(syncs().length, 2);
  assert.ok(syncs()[1].body.older);
  assert.equal(await button('이전 전적 불러오기').count(), 0);
  await toggle.tap();
  await active.waitFor();
  await screen.evaluate(el => el.scrollTop = 0);
  await capture(screen, 'results');
  await latest.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await capture(screen, 'days');

  await nav('캘린더');
  await calendarEntry.waitFor();
  assert.equal(await page.locator('.calendar-grid .calendar-tft').count(), 2);
  assert.match(await calendarEntry.innerText(), /3판/);
  assert.match(await calendarEntry.innerText(), /순방 2회 · 1위 1회/);
  assert.doesNotMatch(await calendarEntry.innerText(), /닉네임|KR1/);
  await capture(page.locator('.calendar-screen'), 'calendar');
  await page.locator('[data-day="2026-12-16"]').tap();
  assert.match(await calendarEntry.innerText(), /1판/);
  await calendarEntry.tap();
  await latest.waitFor();
  assert.equal(syncs().length, 2, 'recently refreshed TFT data should be reused');

  await switchAccount('B');
  await nav('캘린더');
  await page.locator('.calendar-agenda').waitFor();
  assert.equal(await calendarEntry.count(), 0);
  assert.equal(await page.locator('.calendar-grid .calendar-tft').count(), 0);
  await openTft();
  await screen.getByLabel('게임 이름').waitFor();
  assert.equal(await screen.getByLabel('게임 이름').inputValue(), '');
  assert.doesNotMatch(await screen.innerText(), /닉네임|순방률|KR1/);
  assert.equal(await toggle.count(), 0);
  await switchAccount('A');
  await openTft();
  await active.waitFor();
  await toggle.tap();
  await screen.locator('[role=switch][aria-checked=false]').waitFor();
  assert.equal(await screen.locator('.tft-day').count(), 2);
  await nav('캘린더');
  await page.locator('.calendar-agenda').waitFor();
  assert.equal(await calendarEntry.count(), 0);
  assert.equal(await page.locator('.calendar-grid .calendar-tft').count(), 0);
  await page.clock.setFixedTime(new Date('2026-12-17T01:41:00Z'));
  await openTft();
  await screen.getByText('전적을 동기화했어요.', { exact: true }).waitFor();
  assert.deepEqual(syncs().map(({ id, body }) => [id, body.older]), [['A', false], ['A', true], ['A', false]],
    'only the player who completed a manual sync is refreshed after 10 minutes');
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  assert.ok(calls.some(call => call.id === 'B' && call.body.action === 'status'));
  assert.deepEqual(calls.filter(call => call.body.action === 'calendar').map(call => call.body.enabled), [true, false]);
  assert.equal(await page.evaluate(() => window.db.writes.length), 0, 'TFT must not create normal journal records');
  assert.deepEqual(errors, []);
  console.log('PASS: isolated TFT setup, manual sync, KST days, opt-in calendar, two users and mobile layout');
} catch (error) {
  await page?.screenshot({ path: 'test-results/tft-failure.png' });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
