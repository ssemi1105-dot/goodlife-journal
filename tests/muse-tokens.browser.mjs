import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5261, strictPort: false, hmr: false },
  plugins: [{
    name: 'isolated-muse-settings', enforce: 'pre',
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
        const db = fakeDatabase();
        export const supabase = {
          auth: { getSession: async () => {
            const id = window.sessionOwner ?? window.owner;
            return { data: { session: { user: { id }, access_token: 'fixture.' + id + '.session' } } };
          } },
          from: table => db.from(table),
        };`;
    },
  }],
});

let browser;
try {
  await server.listen();
  await mkdir('test-results', { recursive: true });
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({
    isMobile: true, hasTouch: true, viewport: { width: 320, height: 700 },
    timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  await context.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (window.blockCopy) throw new Error('Denied');
      window.copies.push(text);
    } } });
  });
  const errors = [], calls = [];
  const created_at = '2026-12-17T16:15:00Z', revoked_at = '2026-12-17T16:16:00Z';
  const token = 'gl_pat_' + 'X'.repeat(43);
  const rows = {
    A: [{ id: crypto.randomUUID(), name: '만료된 토큰', token_prefix: 'gl_pat_ABCDEFGH', scopes: ['read'], created_at,
      expires_at: '2026-12-17T14:59:59.999Z', last_used_at: created_at, revoked_at: null }],
    B: [],
  };
  let pending, offline = false, unavailable = false;
  await context.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== new URL(base).origin) {
      if (url.hostname === 'cdn.jsdelivr.net' && req.resourceType() === 'stylesheet') return route.fulfill({ body: '', contentType: 'text/css' });
      errors.push('Unexpected external request');
      return route.abort();
    }
    if (url.pathname === '/functions/v1/friend-actions') return route.fulfill({ json: { friends: [] } });
    if (url.pathname === '/functions/v1/google-calendar-connect') return route.fulfill({ json: { configured: false, connected: false } });
    if (url.pathname !== '/api/tokens') return route.continue();
    const owner = req.headers().authorization?.match(/^Bearer fixture\.([AB])\.session$/)?.[1];
    if (!owner || url.search || req.headers().cookie) { errors.push('Unexpected credentials'); return route.abort(); }
    const method = req.method(), body = req.postDataJSON();
    calls.push({ owner, method, body });
    if (unavailable) return route.fulfill({ status: 503, json: { error: { code: 'not_configured', message: 'never render server messages' } } });
    if (method === 'GET') return route.fulfill({ json: { data: rows[owner] } });
    if (method === 'POST') {
      const row = { id: crypto.randomUUID(), token_prefix: token.slice(0, 15), created_at, revoked_at: null, last_used_at: null, ...body };
      rows[owner].unshift(row);
      if (offline) return route.abort();
      if (pending) await pending;
      return route.fulfill({ status: 201, json: { data: { ...row, token } } });
    }
    if (method === 'PATCH') {
      const row = rows[owner].find(item => item.id === body.id);
      if (!body.revoked || !row) { errors.push('Bad revoke request'); return route.abort(); }
      row.revoked_at = revoked_at;
      return route.fulfill({ json: { data: row } });
    }
    errors.push('Unexpected method');
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', event => { if (event.text().includes(token)) errors.push('Logged token'); });
  await page.clock.install({ time: new Date(created_at) });
  const nav = name => page.locator('.bottom-nav').getByRole('button', { name, exact: true }).tap();
  const panel = page.getByRole('region', { name: '개인 API 토큰' });
  const button = (name, root = panel) => root.getByRole('button', { name, exact: true });
  const toggle = panel.getByRole('button', { name: /Muse API 토큰/ });
  const openSettings = async () => {
    await nav('설정');
    const section = page.locator('.settings-section-toggle').filter({ hasText: '알림/연동' });
    if (await section.getAttribute('aria-expanded') !== 'true') await section.tap();
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  };
  const noSecret = async () => {
    assert.equal(await page.evaluate(pat => document.body.innerText.includes(pat) || JSON.stringify([localStorage, sessionStorage, history.state]).includes(pat), token), false);
  };
  const fits = async () => assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth));
  const check = name => panel.getByRole('checkbox', { name, exact: true });
  const issue = () => button('새 토큰 발급').tap();
  const submit = () => button('토큰 발급').tap();

  await page.goto(base);
  await openSettings();
  assert.equal(calls.length, 0, 'opening settings does not load tokens');
  await toggle.tap();
  await panel.getByText('만료됨').waitFor();
  await button('API 주소 복사').tap();
  assert.deepEqual(await page.evaluate(() => window.copies), [base + 'api/v1']);
  await issue();
  assert.equal(await check('조회').isChecked(), true);
  assert.equal(await check('작성·수정').isChecked(), false);
  const date = panel.getByLabel('만료일', { exact: true });
  assert.equal(await date.inputValue(), '2027-01-17', 'default through 30 days from today in Korea');
  assert.equal(await date.getAttribute('min'), '2026-12-18');
  await check('조회').uncheck();
  assert.ok(await button('토큰 발급').isDisabled());
  await check('조회').check();
  await check('작성·수정').check();
  await panel.getByLabel('토큰 이름').fill('  내 뮤즈  ');
  await date.fill('2026-12-31');
  await fits();
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'test-results/muse-form-320.png' });
  await submit();
  await button('토큰 복사').waitFor();
  assert.deepEqual(calls.at(-1), {
    owner: 'A', method: 'POST', body: { name: '내 뮤즈', scopes: ['read', 'write'], expires_at: '2026-12-31T14:59:59.999Z' },
  });
  assert.equal(await panel.getByText(token, { exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => window.copies.length), 1);
  await fits();
  await page.evaluate(() => { window.blockCopy = true; });
  await button('토큰 복사').tap();
  await panel.getByText(/직접 복사/).waitFor();
  await page.evaluate(() => { window.blockCopy = false; });
  await button('토큰 복사').tap();
  assert.equal(await page.evaluate(() => window.copies.at(-1)), token);
  await button('저장했어요').tap();
  await noSecret();
  await button('토큰 목록 새로고침').tap();
  const active = panel.getByRole('listitem').filter({ hasText: '내 뮤즈' });
  await active.getByText('사용 가능').waitFor();
  await noSecret();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('토큰 폐기', active).tap();
  await button('취소', active).tap();
  assert.equal(calls.filter(c => c.method === 'PATCH').length, 0);
  await button('토큰 폐기', active).tap();
  await fits();
  await page.screenshot({ path: 'test-results/muse-confirm-390.png' });
  await button('폐기하기', active).tap();
  await active.getByText('폐기됨').waitFor();
  assert.deepEqual(calls.at(-1), { owner: 'A', method: 'PATCH', body: { id: rows.A[0].id, revoked: true } });
  assert.equal(await active.getByRole('button').count(), 0);

  await issue();
  await check('조회').uncheck();
  await check('작성·수정').check();
  await check('만료일 없음').check();
  await submit();
  await button('토큰 복사').waitFor();
  assert.deepEqual(calls.at(-1).body, { name: 'Muse', scopes: ['write'], expires_at: null });
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await noSecret();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

  const before = calls.length;
  await page.evaluate(() => { window.sessionOwner = 'B'; });
  await toggle.tap();
  await panel.getByText(/로그인을 확인/).waitFor();
  assert.equal(calls.length, before, 'wrong owner must never send a request');
  await page.evaluate(() => { delete window.sessionOwner; });
  unavailable = true;
  await button('토큰 목록 새로고침').tap();
  await panel.getByText(/서버 설정/).waitFor();
  assert.doesNotMatch(await panel.textContent(), /never render/);
  unavailable = false;
  await button('토큰 목록 새로고침').tap();
  await issue();
  offline = true;
  await submit();
  await panel.getByText(/발급 결과를 확인/).waitFor();
  assert.equal(await button('토큰 발급').count(), 0, 'never retry a lost POST automatically');
  offline = false;
  await button('토큰 목록 새로고침').tap();
  await issue();
  await noSecret();

  async function holdIssue() {
    let resume;
    pending = new Promise(resolve => { resume = resolve; });
    const request = page.waitForRequest(req => req.url() === base + 'api/tokens' && req.method() === 'POST');
    await submit();
    await request;
    return resume;
  }
  // Another tab changes the session before React remounts for the new user.
  const finishStale = await holdIssue();
  await page.evaluate(() => { window.sessionOwner = 'B'; });
  finishStale();
  await panel.getByText(/로그인을 확인/).waitFor();
  await noSecret();
  await page.evaluate(() => { delete window.sessionOwner; });
  await button('토큰 목록 새로고침').tap();
  await issue();
  const resume = await holdIssue();
  await page.evaluate(() => window.switchAccount('B'));
  await page.locator('.journal-home h1').filter({ hasText: '사용자B' }).waitFor();
  resume();
  await openSettings();
  await toggle.tap();
  await panel.getByText('아직 발급한 토큰이 없어요.').waitFor();
  assert.doesNotMatch(await panel.textContent(), /내 뮤즈|만료된 토큰/);
  assert.equal(calls.at(-1).owner, 'B');
  await noSecret();
  assert.deepEqual(errors, []);
  console.log('Muse settings passed: isolated accounts, opt-in loading, scopes, KST expiry, one-time display, copy, revoke, bfcache, lost response and 320/390px. No production network.');
} finally { await browser?.close(); await server.close(); }
