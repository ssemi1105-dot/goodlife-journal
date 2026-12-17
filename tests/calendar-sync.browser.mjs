import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5259, strictPort: false, hmr: false },
  plugins: [{
    name: 'calendar-sync-fixture', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        import { useState } from 'react';
        export function useAuth() {
          const [id, setId] = useState('A');
          window.owner = id;
          window.switchAccount = setId;
          return { userId: id, session: { user: { id } }, profile: { id, display_name: '사용자' + id } };
        }`;
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        import { fakeDatabase } from '/tests/helpers/tcxFixture.mjs';
        export const isSupabaseConfigured = true, SUPABASE_URL = location.origin;
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        const db = window.db = fakeDatabase();
        export const supabase = {
          auth: { getSession: async () => ({data:{session:{user:{id:window.owner},access_token:window.owner}}}) },
          from: table => db.from(table),
        };`;
    },
  }],
});

let browser, page;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({
    isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 },
    timezoneId: 'Asia/Seoul', reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const errors = [], calls = [];
  const stampA = '2026-12-17T01:00:00Z', stampB = '2026-12-17T01:01:00Z';
  const connections = {
    A: { connected: true, connectedAt: stampA, configured: true, email: 'alice@example.invalid',
      sync: { enabled: false, lastSyncedAt: null } },
    B: { connected: true, connectedAt: stampB, configured: true, email: 'bob@example.invalid',
      sync: { enabled: true, lastSyncedAt: '2026-12-17T01:20:00Z' } },
  };
  const syncA = { action: 'sync', connectedAt: stampA };
  const date = '2026-12-17';
  const local = { title: '도서관', date, endDate: date, startTime: '13:00', endTime: '14:00' };
  const google = { ...local, title: '도서관 시간 변경', startTime: '14:00', endTime: '15:00' };
  const conflict = { id: 'a1', local, google };
  let next, delay;
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === new URL(base).origin) {
      if (url.pathname === '/functions/v1/friend-actions') return route.fulfill({ json: { friends: [] } });
      if (url.pathname !== '/functions/v1/google-calendar-connect') return route.continue();
      const owner = req.headers().authorization?.slice(7);
      const body = req.postDataJSON();
      calls.push({ owner, body });
      const connection = connections[owner];
      if (connection && body.action === 'status') return route.fulfill({ json: connection });
      if (!connection?.connected || !['sync', 'pause', 'disconnect'].includes(body.action)) {
        errors.push('Unexpected request by ' + owner);
        return route.abort();
      }
      if (body.connectedAt !== connection.connectedAt) {
        return route.fulfill({ status: 409, json: { error: 'connection_changed' } });
      }
      if (body.action === 'disconnect') {
        connections[owner] = { connected: false, configured: true };
        return route.fulfill({ json: { revoked: true } });
      }
      const { sync } = connection;
      if (body.action === 'pause') {
        sync.enabled = false;
        return route.fulfill({ json: sync });
      }
      if (body.enable) sync.enabled = true;
      if (!sync.enabled) errors.push('Synced while disabled');
      const response = next, wait = delay;
      next = delay = undefined;
      if (wait) await wait;
      if (response?.offline) return route.abort('internetdisconnected');
      if (response?.error) return route.fulfill({ status: 409, json: response });
      sync.lastSyncedAt = '2026-12-17T01:30:00.000Z';
      return route.fulfill({ json: { ...sync, changed: false, more: false, skipped: 0, conflicts: [], ...response } });
    }
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/css', body: '' });
    errors.push('Unexpected request to ' + url.hostname);
    return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  await page.clock.install({ time: new Date('2026-12-17T01:30:00Z') });
  const panel = page.locator('.google-calendar-connection');
  const button = (name, root = panel) => root.getByRole('button', { name, exact: true });
  const nav = name => button(name, page.locator('.bottom-nav')).tap();
  const openSettings = async () => {
    await nav('설정');
    const toggle = page.locator('.settings-section-toggle').filter({ hasText: '알림/연동' });
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.tap();
    await panel.waitFor();
  };
  const noOverflow = async root => assert.deepEqual(await root.evaluate(el => [el, ...el.querySelectorAll('button')]
    .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className)), []);
  const addImported = (title, owner = 'A') => page.evaluate(({ title, local, owner }) => {
    const timestamp = new Date().toISOString();
    const id = 'import-' + owner;
    window.db.rows.set(id, {
      category_id: '__calendar_event', user_id: owner, id, title, occurred_on: local.date,
      created_at: timestamp, updated_at: timestamp, data: { ...local, title, memo: '' },
    });
  }, { title, local, owner });
  const syncRequest = () => page.waitForRequest(req =>
    req.url().endsWith('/functions/v1/google-calendar-connect') && req.postDataJSON()?.action === 'sync');

  await page.goto(base);
  await openSettings();
  await button('동기화 시작').waitFor();
  assert.match(await panel.innerText(), /금액, 사진, 메모/);
  assert.deepEqual(calls.map(call => call.body), [{ action: 'status' }]);
  await noOverflow(panel);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/calendar-sync-start.png' });
  await addImported('Google에서 가져온 일정');
  next = { more: true, changed: true };
  await button('동기화 시작').tap();
  await panel.getByText('남은 일정 불러오는 중').waitFor();
  next = { conflicts: [conflict], skipped: 1 };
  await panel.getByText(/확인이 필요한 일정/).waitFor();
  assert.deepEqual(calls.slice(1).map(call => call.body),
    [{ ...syncA, enable: true }, syncA]);
  assert.match(await panel.innerText(), /지원하지 않는 일정 1건/);
  assert.equal(await button('선택한 내용 적용').isDisabled(), true);
  await page.setViewportSize({ width: 320, height: 700 });
  await panel.getByText(google.title).tap();
  await noOverflow(panel);
  await panel.locator('.gc-conflict').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/calendar-sync-conflict.png' });
  next = { error: 'stale_conflict' };
  await button('Google 일정으로 맞추기').tap();
  await panel.getByText(/선택하는 동안/).waitFor();
  assert.deepEqual(calls.at(-1).body, { ...syncA, resolve: { id: 'a1', choice: 'google' } });
  assert.equal(await button('Google 일정으로 맞추기').isDisabled(), true);
  next = { conflicts: [{ id: 'a2', local: null, google }] };
  await button('지금 동기화').tap();
  await panel.getByText('삭제됨').tap();
  await button('Google에서도 삭제').waitFor();
  await panel.getByText(google.title).tap();
  await button('Google 일정으로 맞추기').tap();
  await panel.locator('.gc-conflict').waitFor({ state: 'detached' });
  assert.deepEqual(calls.at(-1).body.resolve, { id: 'a2', choice: 'google' });

  await nav('캘린더');
  const calendar = page.locator('.calendar-screen');
  const manual = button('Google 캘린더 지금 동기화', calendar);
  await calendar.getByText('Google에서 가져온 일정').waitFor();
  const cells = calendar.locator('.calendar-grid [data-day]');
  const selected = calendar.locator('.calendar-grid [data-day][aria-pressed=true]');
  assert.equal(await cells.count(), 21);
  assert.equal(await selected.getAttribute('data-day'), date);
  await selected.locator('.calendar-mint').waitFor();
  await manual.waitFor();
  await button('월간', calendar).tap();
  assert.equal(await cells.count(), 31);
  assert.equal(await selected.getAttribute('data-day'), date);
  await selected.locator('.calendar-mint').waitFor();
  await calendar.getByRole('button', { name: /Google 동기화 설정 열기/ }).waitFor();
  await manual.waitFor();
  await noOverflow(calendar);
  await button('3주', calendar).tap();
  assert.equal(await cells.count(), 21);
  assert.equal(await selected.getAttribute('data-day'), date);
  await calendar.getByText('Google에서 가져온 일정').waitFor();
  await noOverflow(calendar);
  await page.screenshot({ path: 'test-results/calendar-sync-compact.png' });
  await button('일정 추가', calendar).tap();
  await page.getByLabel('일정 제목').fill('독서 모임');
  const saved = syncRequest();
  await button('일정 저장', page).tap();
  assert.deepEqual((await saved).postDataJSON(), syncA);
  await calendar.getByText('독서 모임').waitFor();

  // The edge function may have committed an import before the failure.
  await addImported('부분 저장 일정');
  next = { error: 'sync_error' };
  await manual.tap();
  await calendar.getByText('부분 저장 일정').waitFor();
  await calendar.getByText('동기화 확인 필요').waitFor();
  next = { error: 'calendar_missing' };
  await manual.tap();
  await calendar.getByRole('button', { name: /Google 동기화 설정 열기/ }).tap();
  await button('새 캘린더 만들기').tap();
  await button('새로 만들기').tap();
  await button('지금 동기화').waitFor();
  assert.deepEqual(calls.at(-1).body, { ...syncA, enable: true, recreate: true });
  await button('일시 정지').tap();
  await button('동기화 다시 시작').waitFor();
  const paused = calls.length;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.reload();
  await page.locator('.journal-home').waitFor();
  assert.equal(calls.length, paused);
  await openSettings();
  await button('동기화 다시 시작').tap();
  await button('지금 동기화').waitFor();

  // Queue pause while a batch is in flight. It must wait for that request's
  // server-side lock, then stop before the next page.
  let release;
  delay = new Promise(resolve => { release = resolve; });
  next = { more: true };
  const foreground = syncRequest();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await foreground;
  await button('일시 정지').tap();
  await panel.getByText('현재 작업을 마치면 멈춰요').waitFor();
  assert.equal(calls.at(-1).body.action, 'sync');
  release();
  delay = null;
  await button('동기화 다시 시작').waitFor();
  assert.deepEqual(calls.at(-1).body, { action: 'pause', connectedAt: stampA });
  await button('동기화 다시 시작').tap();
  await button('지금 동기화').waitFor();

  const launch = syncRequest();
  await page.reload();
  assert.deepEqual((await launch).postDataJSON(), syncA);
  await openSettings();
  await button('지금 동기화').waitFor();

  // A transport failure can follow a committed write. The online event
  // must resume this same connection without another activation click.
  next = { offline: true };
  await button('지금 동기화').tap();
  await panel.getByRole('alert').waitFor();
  await addImported('연결 복구 일정');
  const recovered = syncRequest();
  next = { changed: true };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  assert.deepEqual((await recovered).postDataJSON(), syncA);
  await button('지금 동기화').waitFor();
  assert.equal(await panel.getByRole('alert').count(), 0);
  await nav('캘린더');
  await calendar.getByText('연결 복구 일정').waitFor();
  await openSettings();

  // An already-online provider outage also retries, with no need to switch
  // tabs or wake the device. Do not retry in a tight loop.
  next = { error: 'sync_error' };
  await button('지금 동기화').tap();
  await panel.getByRole('alert').waitFor();
  await button('지금 동기화').waitFor();
  const beforeRetry = calls.length;
  await page.clock.fastForward(8000);
  assert.equal(calls.length, beforeRetry);
  const retry = syncRequest();
  await page.clock.fastForward(9000);
  assert.deepEqual((await retry).postDataJSON(), syncA);
  await panel.getByRole('alert').waitFor({ state: 'detached' });
  await button('지금 동기화').waitFor();

  // Revoked grants need the owner's attention. Online/focus events alone
  // cannot renew them. The real callback is exercised by google-calendar.browser.
  next = { error: 'invalid_grant' };
  await button('지금 동기화').tap();
  await panel.getByText('권한 재승인 필요', { exact: true }).first().waitFor();
  assert.equal(await button('권한 재승인').isEnabled(), true);
  const expired = calls.length;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(301000);
  await noOverflow(panel);
  assert.equal(calls.length, expired);
  const renewedA = '2026-12-17T01:25:00Z';
  connections.A.connectedAt = renewedA;
  const resumed = syncRequest();
  await page.reload();
  await openSettings();
  assert.deepEqual((await resumed).postDataJSON(), { action: 'sync', connectedAt: renewedA });
  await button('지금 동기화').waitFor();
  assert.doesNotMatch(await panel.innerText(), /재승인 필요|만료됐어요/);

  // Switch accounts during A's response, then let B receive an unrelated
  // conflict first. A's late result must not overwrite B or trigger a reload.
  await addImported('사용자A 등산 일정');
  await addImported('사용자B 출근 일정', 'B');
  delay = new Promise(resolve => { release = resolve; });
  next = { conflicts: [conflict], more: true, changed: true };
  const pending = syncRequest();
  await button('지금 동기화').tap();
  const delayedA = await pending;
  assert.deepEqual(delayedA.postDataJSON(), { action: 'sync', connectedAt: renewedA });
  await page.evaluate(() => window.switchAccount('B'));
  await page.locator('.journal-home').getByText(/사용자B님의 기록/).waitFor();
  const bobTitle = '사용자B 회의시간 변경';
  next = { conflicts: [{ id: 'b1', local: null, google: { ...google, title: bobTitle } }] };
  await openSettings();
  await panel.getByText('bob@example.invalid').waitFor();
  await panel.getByText(bobTitle).waitFor();
  const reads = await page.evaluate(() => window.db.reads.length);
  release();
  await (await delayedA.response())?.finished();
  await panel.getByText(bobTitle).tap();
  assert.doesNotMatch(await panel.innerText(), /alice|도서관|사용자A/);
  assert.equal(await page.evaluate(() => window.db.reads.length), reads);
  assert.deepEqual(calls.filter(c => c.owner === 'B').map(c => c.body),
    [{ action: 'status' }, { action: 'sync', connectedAt: stampB }]);
  await button('Google 일정으로 맞추기').tap();
  await panel.locator('.gc-conflict').waitFor({ state: 'detached' });
  assert.deepEqual(calls.at(-1), { owner: 'B', body: {
    action: 'sync', connectedAt: stampB, resolve: { id: 'b1', choice: 'google' },
  } });
  await nav('캘린더');
  await calendar.getByText('사용자B 출근 일정').waitFor();
  assert.doesNotMatch(await calendar.innerText(), /사용자A|도서관/);
  await openSettings();

  // A different device relinked B to a new Google account. This stale
  // panel must clear its previous identity and wait for fresh consent.
  const newB = '2026-12-17T01:29:00Z';
  connections.B = { ...connections.B, email: 'bob2@example.invalid', connectedAt: newB,
    sync: { enabled: false, lastSyncedAt: null } };
  await button('지금 동기화').tap();
  await panel.getByText(/연결이 바뀌었어요/).waitFor();
  assert.doesNotMatch(await panel.innerText(), /alice|bob|도서관|사용자B/);
  const stale = calls.length;
  await button('다시 확인').tap();
  await panel.getByText('bob2@example.invalid').waitFor();
  await button('동기화 시작').waitFor();
  assert.deepEqual(calls.slice(stale), [{ owner: 'B', body: { action: 'status' } }]);
  await button('동기화 시작').tap();
  await button('지금 동기화').waitFor();
  assert.deepEqual(calls.at(-1), { owner: 'B', body: { action: 'sync', connectedAt: newB, enable: true } });
  await button('연결 해제').tap();
  await button('해제하기').tap();
  await button('Google 계정 연결').waitFor();
  assert.deepEqual(calls.at(-1), { owner: 'B', body: { action: 'disconnect', connectedAt: newB } });
  assert.doesNotMatch(await panel.innerText(), /alice|도서관|동기화 켜짐/);
  const back = syncRequest();
  await page.evaluate(() => window.switchAccount('A'));
  assert.deepEqual((await back).postDataJSON(), { action: 'sync', connectedAt: renewedA });
  await nav('캘린더');
  await calendar.getByText('사용자A 등산 일정').waitFor();
  assert.doesNotMatch(await calendar.innerText(), /사용자B|bob/);
  await openSettings();
  await panel.getByText('alice@example.invalid').waitFor();
  assert.doesNotMatch(await panel.innerText(), /사용자B|bob/);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), /alice|도서관|bob|등산 일정|출근 일정/);
  assert.deepEqual(errors, []);
  console.log('PASS: sync activation, paged recovery, conflicts, pause, offline retry, reapproval, stale links and two active accounts at mobile widths.');
} catch (error) {
  await page?.screenshot({ path: 'test-results/calendar-sync-failure.png' });
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
