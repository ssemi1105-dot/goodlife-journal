import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { build, preview } from 'vite';
import { A, B, calendarBackend } from './helpers/googleCalendarFixture.mjs';

// Exercise both compiled entry points, the real Supabase session client,
// and the Edge handler. Only browser-to-localhost requests reach a network.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const api = 'https://calendar-fixture.invalid';
const key = 'sb-calendar-fixture-auth-token';
const outDir = 'test-results/google-calendar-dist';
await mkdir('test-results', { recursive: true });
await build({
  envFile: false, logLevel: 'silent', build: { outDir, emptyOutDir: false },
  define: {
    'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(api),
    'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('mock-anon-key'),
  },
});
const server = await preview({
  envFile: false, logLevel: 'silent', build: { outDir },
  preview: { host: '127.0.0.1', port: 5249, strictPort: false },
});
let browser, page;
try {
  const base = server.resolvedUrls.local[0];
  const origin = new URL(base).origin;
  const callback = base + 'google-calendar-callback.html';
  const { handler, db, google, env } = calendarBackend(origin);
  browser = await chromium.launch({ channel:'msedge', headless:true });
  const context = await browser.newContext({
    serviceWorkers: 'block', viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true, reducedMotion: 'reduce',
  });
  const errors = [], requests = [];
  const session = (id, token) => ({
    user: { id, email: token + '@example.invalid' }, access_token: token, refresh_token: 'mock-local-session',
    token_type: 'bearer', expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
  const alice = session(A, 'alice'), bob = session(B, 'bob');
  await context.addInitScript(({ origin, key, alice }) => {
    if (location.origin === origin && !localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(alice));
  }, { origin, key, alice });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.headers().referer?.includes('code=')) errors.push('Leaked OAuth referrer');
    if (url.origin === origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net' && request.resourceType() === 'stylesheet') {
      return route.fulfill({ contentType:'text/css', body:'' });
    }
    if (url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth') {
      return route.fulfill({ contentType:'text/html', body:'<p>Mock Google authorization</p>' });
    }
    if (url.origin === api) {
      const headers = request.headers();
      const token = headers.authorization?.slice(7);
      if (url.pathname === '/functions/v1/google-calendar-connect') {
        const body = request.postDataJSON();
        if (body.action === 'complete') assert.equal(page.url(), callback, 'callback strips query before exchange');
        requests.push({ action: body.action, token });
        assert.equal(headers.apikey, 'mock-anon-key');
        const result = await handler(new Request(request.url(), { method:'POST', headers, body:request.postData() }));
        return route.fulfill({ status:result.status, body:await result.text(), headers:Object.fromEntries(result.headers) });
      }
      if (request.method() === 'OPTIONS') return route.fulfill({status:204});
      if (url.pathname === '/functions/v1/friend-actions') return route.fulfill({json:{friends:[]}});
      if (url.pathname === '/rest/v1/profiles') return route.fulfill({json:[{id:token === 'alice' ? A : B, display_name:token}]});
      if (url.pathname === '/rest/v1/app_settings' || url.pathname === '/rest/v1/user_share_settings') return route.fulfill({json:[]});
      if (url.pathname === '/rest/v1/records' && request.method() === 'GET') {
        return route.fulfill({ json:[], headers:{ 'Content-Range':'*/0', 'Access-Control-Expose-Headers':'Content-Range' } });
      }
    }
    errors.push(request.method() + ' ' + url.origin + url.pathname);
    return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  const panel = page.locator('.google-calendar-connection');
  const button = (name, root = panel) => root.getByRole('button', { name, exact:true });
  const shot = async name => {
    await panel.scrollIntoViewIfNeeded();
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await page.screenshot({path:'test-results/google-calendar-' + name + '.png'});
  };
  async function settings() {
    await button('설정', page.locator('.bottom-nav')).tap();
    const toggle = page.locator('.settings-section-toggle').filter({hasText:'알림/연동'});
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.tap();
    await panel.waitFor();
  }
  async function start(reconnect = false) {
    await button(reconnect ? '권한 재승인' : 'Google 계정 연결').tap();
    await page.waitForURL('https://accounts.google.com/**');
    const url = new URL(page.url());
    const query = url.searchParams;
    assert.equal(query.get('redirect_uri'), callback);
    assert.equal(query.get('access_type'), 'offline');
    assert.equal(query.get('code_challenge_method'), 'S256');
    assert.ok(!url.search.includes('mock-secret'));
    return query;
  }
  const finish = (query, params) => page.goto(callback + '?' + new URLSearchParams({state:query.get('state'), ...params}));
  async function assertSession(expected) {
    const state = await page.evaluate(key => ({
      session:JSON.parse(localStorage.getItem(key)),
      stored:JSON.stringify([localStorage,sessionStorage,history.state]),
      pending:sessionStorage.getItem('goodlife.calendar.pending'),
    }), key);
    assert.equal(state.session.user.id, expected.user.id);
    assert.equal(state.session.access_token, expected.access_token);
    assert.equal(state.pending, null);
    assert.doesNotMatch(state.stored, /refresh-alice|access-alice|mock-secret|provider-code|code_verifier|refresh_ciphertext/);
    assert.equal(page.url(), base);
  }

  await page.goto(base);
  await page.locator('.journal-home').waitFor();
  assert.equal(requests.length, 0);
  const encryptionKey = env.GOOGLE_CALENDAR_ENCRYPTION_KEY;
  env.GOOGLE_CALENDAR_ENCRYPTION_KEY = '';
  await settings();
  await panel.getByText('준비 중', { exact:true }).waitFor();
  assert.equal(await button('Google 계정 연결').count(), 0);
  env.GOOGLE_CALENDAR_ENCRYPTION_KEY = encryptionKey;
  await button('다시 확인').tap();
  await button('Google 계정 연결').waitFor();
  await shot('ready');

  const first = await start();
  await finish(first, { code:'provider-code-alice' });
  await panel.getByText('alice@example.invalid').waitFor();
  assert.equal(google.exchanges.length, 1);
  assert.equal(createHash('sha256').update(google.exchanges[0].code_verifier).digest('base64url'), first.get('code_challenge'));
  await assertSession(alice);
  await shot('connected');
  await button('연결 결과 닫기').tap();
  const cancel = await start(true);
  await finish(cancel, { error:'access_denied', error_description:'never-show-this' });
  await panel.getByText(/취소했어요/).waitFor();
  assert.equal(db.rows.get(A).pending_phase, null);
  assert.ok(requests.some(row => row.action === 'cancel'));
  await panel.getByText('alice@example.invalid').waitFor();
  assert.equal(google.exchanges.length, 1);
  assert.doesNotMatch(await panel.innerText(), /never-show-this/);
  await assertSession(alice);
  const changed = await start(true);
  await finish(changed, { code:'bob' });
  await panel.getByText(/이미 연결한/).waitFor();
  await panel.getByText('alice@example.invalid').waitFor();
  const renew = await start(true);
  await finish(renew, {code:'alice'});
  await panel.getByText(/연결했어요/).waitFor();
  await panel.getByText('alice@example.invalid').waitFor();
  await assertSession(alice);

  const crossed = await start(true);
  const otherTab = await context.newPage();
  await otherTab.goto(base);
  await otherTab.evaluate(({key,bob}) => localStorage.setItem(key, JSON.stringify(bob)), {key,bob});
  await otherTab.close();
  const before = google.exchanges.length;
  await finish(crossed, {code:'must-not-exchange'});
  await page.getByText(/연결을 시작한 Goodlife 계정/).waitFor();
  assert.equal(google.exchanges.length, before);
  await page.getByRole('link', { name:'Goodlife로 돌아가기' }).tap();
  await settings();
  await button('Google 계정 연결').waitFor();
  assert.doesNotMatch(await panel.innerText(), /alice/);
  await page.setViewportSize({width:320,height:690});
  const second = await start();
  await finish(second,{code:'bob'});
  await panel.getByText('bob@example.invalid').waitFor();
  await assertSession(bob);
  await button('연결 해제').tap();
  await shot('confirm-320');
  await button('취소').tap();
  assert.equal(google.revoked.length, 0);
  await button('연결 해제').tap();
  google.onRevoke = () => { throw new Error('simulated outage'); };
  await button('해제하기').tap();
  await panel.getByRole('link', {name:'Google 계정에서 권한 해제'}).waitFor();
  assert.equal(db.rows.has(B), false);
  assert.equal(db.rows.get(A).email, 'alice@example.invalid');
  google.onRevoke = null;
  await assertSession(bob);
  const again = await start();
  await finish(again, {code:'bob'});
  await panel.getByText('bob@example.invalid').waitFor();
  await button('연결 해제').tap();
  await button('해제하기').tap();
  await panel.getByText(/연결을 해제했어요/).waitFor();
  assert.equal(db.rows.has(B), false);
  await assertSession(bob);
  await finish(again, {code:'replayed-code'});
  await page.getByText(/계정 연결을 확인할 수/).waitFor();
  assert.equal(page.url(), callback);
  assert.equal(db.rows.has(B), false);
  assert.deepEqual(errors, []);
  console.log('PASS: production Vite entries, existing Supabase sessions, private OAuth, cancel, reapprove, cross-tab account switch, revoke, replay and mobile settings. No external network.');
} catch (error) {
  await page?.screenshot({path:'test-results/google-calendar-failure.png'});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
