import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import { APP_VERSION } from '../src/lib/appVersion.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false, logLevel: 'silent', server: { host: '127.0.0.1', port: 5228, strictPort: false, hmr: false },
  plugins: [{
    name: 'private-calendar-fixture', enforce: 'pre',
    load(id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      if (path.endsWith('/src/hooks/useAuth.js')) return `
        import { useState } from 'react';
        export function useAuth() {
          const [id, setId] = useState('A');
          window.switchAccount = setId;
          return { userId: id, session: { user: { id } }, profile: { id, display_name: '사용자' + id } };
        }`;
      if (path.endsWith('/src/lib/supabaseClient.js')) return `
        import { fakeDatabase } from '/tests/helpers/tcxFixture.mjs';
        export const isSupabaseConfigured = true, SUPABASE_URL = location.origin;
        export const SUPABASE_ANON_KEY = 'fixture', SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        const db = window.db = fakeDatabase();
        const settings = new Map();
        const favorites = ['workMeal','video','shopping','workout'];
        function seed(id, category_id, date, title, amount, extra, user_id = 'A') {
          const timestamp = date + 'T01:00:00.000Z';
          db.rows.set(id, { id, category_id, user_id, occurred_on: date, title, amount, created_at: timestamp,
            updated_at: timestamp, data: {date, title, ...extra} });
        }
        seed('a', 'workMeal', '2026-12-17', '구내식당', 9200, { restaurant:'구내식당',
          companyMealPaymentType:'법인카드', menuItems:[{name:'제육볶음 정식', amount:9200}] });
        seed('b', 'video', '2026-12-17', '겨울의 레시피', 0, { mediaType:'드라마', episodeEnd:6 });
        seed('c', 'shopping', '2026-12-17', '마트 장보기', 23400, { store:'마트 장보기', productItems:[{name:'식료품', amount:23400}] });
        seed('d', 'domesticTravel', '2026-12-05', '강릉 여행', 312000,
          { region:'강릉', startDate:'2026-12-05', endDate:'2026-12-06' });
        seed('e', 'subscription', '2026-11-21', '영화', 13500, { monthlyCost:13500, billingDay:'21', active:true, service:'영화' });
        seed('f', '__calendar_event', '2026-12-17', '필라테스 수업', 0,
          { endDate:'2026-12-17', startTime:'20:00', endTime:'21:00', memo:'' });
        seed('g', '__calendar_event', '2026-12-17', '다른 계정의 일정', 0, { endDate:'2026-12-17' }, 'B');
        for (const day of [1,2,3,5,7,8,9,10,11,12,14,15,16]) {
          seed('run'+day, 'workout', '2026-12-'+String(day).padStart(2,'0'), '퇴근 후 러닝', 0, {distanceKm:4});
        }
        export const supabase = {
          auth: { getSession: async () => ({data:{session:null}}) },
          from(table) {
            if (table !== 'app_settings') return db.from(table);
            let user;
            return { select(){return this;}, eq(_,id){user=id;return this;},
              async maybeSingle(){return {data:settings.get(user) || {user_id:user,finance_modes:{__favorite_categories:favorites}}};},
              async upsert(row){settings.set(row.user_id,row);return {error:null};} };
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
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    timezoneId: 'Asia/Seoul', reducedMotion: 'reduce', serviceWorkers: 'block' });
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/functions/v1/friend-actions') return route.fulfill({ json: { friends: [] } });
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.hostname === 'api.open-meteo.com' || url.hostname === 'archive-api.open-meteo.com') {
      return route.fulfill({ json: { daily: { weathercode:[0], temperature_2m_max:[5], temperature_2m_min:[-3] } } });
    }
    errors.push('Unexpected network request: ' + url.hostname);
    return route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.clock.setFixedTime(new Date('2026-12-17T01:30:00Z'));
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const nav = name => button(name, page.locator('.bottom-nav')).tap();
  const home = page.locator('.journal-home');
  const cal = page.locator('.calendar-screen');
  const agenda = cal.locator('.calendar-agenda');
  const day = d => cal.locator('[data-day="2026-12-' + String(d).padStart(2,'0') + '"]');
  const dialog = page.locator('.calendar-dialog');
  const closeDialog = () => dialog.waitFor({ state:'detached' });
  const overflow = root => root.evaluate(el => [el, ...el.querySelectorAll('button, input, .calendar-grid, .journal-recent-row')]
    .filter(node => node.scrollWidth > node.clientWidth + 1)
    .map(node => [node.className, node.type, node.scrollWidth, node.clientWidth]));
  const shot = name => page.screenshot({ path: 'test-results/calendar-' + name + '.png' });
  await page.goto(base);
  await button('오늘의 캘린더 열기').waitFor();
  await shot('home');
  assert.doesNotMatch(await home.innerText(), /필라테스|다른 계정/);
  assert.match(await home.innerText(), /제육볶음 정식/);
  const count = await home.locator('.journal-finance').innerText();
  await button('다가오는 일정').tap();
  const upcoming = page.locator('.upcoming-dialog');
  await upcoming.getByText('필라테스 수업').waitFor();
  assert.doesNotMatch(await upcoming.innerText(), /다른 계정/);
  await shot('upcoming');
  await upcoming.getByText('영화 결제').tap();
  assert.equal(await day(21).getAttribute('aria-pressed'), 'true');
  await nav('홈');
  await button('오늘의 캘린더 열기').tap();
  await agenda.getByText('필라테스 수업').waitFor();
  assert.equal(await agenda.locator('.record-card').count(), 3);
  assert.match(await agenda.innerText(), /6화/);
  assert.match(await agenda.locator('header').innerText(), /23,400원/);
  assert.doesNotMatch(await cal.innerText(), /다른 계정/);
  for (const width of [390,320,768]) {
    await page.setViewportSize({ width, height: 844 });
    assert.deepEqual(await overflow(cal), [], 'calendar overflow ' + width);
    await shot(String(width));
  }
  await page.setViewportSize({ width:320, height:700 });
  await day(6).tap();
  assert.match(await agenda.innerText(), /강릉/);
  assert.doesNotMatch(await agenda.locator('header').innerText(), /312,000/);
  await day(21).tap();
  assert.match(await agenda.innerText(), /13,500원 예정/);
  assert.doesNotMatch(await agenda.locator('header').innerText(), /지출/);
  await button('다음 달').tap();
  assert.match(await cal.locator('h1').innerText(), /2027년 1월/);
  await button('오늘').tap();
  await day(18).tap();
  await button('일정 추가').tap();
  await dialog.getByLabel('일정 제목').fill('친구와 저녁');
  await dialog.getByLabel('종료일').fill('2026-12-19');
  await dialog.getByLabel('하루 종일').uncheck();
  assert.deepEqual(await overflow(dialog), []);
  await shot('editor-320');
  await button('일정 저장').tap();
  await closeDialog();
  await day(19).tap();
  await agenda.getByText('친구와 저녁').tap();
  await dialog.getByLabel('일정 제목').fill('식사 약속');
  await dialog.getByLabel('종료일').fill('2026-12-18');
  await dialog.getByLabel('종료 시간').fill('08:00');
  await button('일정 저장').tap();
  await dialog.getByRole('alert').waitFor();
  await dialog.getByLabel('종료 시간').fill('11:00');
  await button('일정 저장').tap();
  await closeDialog();
  await agenda.getByText('식사 약속').waitFor();
  assert.equal(await day(18).getAttribute('aria-pressed'), 'true');
  await nav('홈');
  assert.equal(await home.locator('.journal-finance').innerText(), count, 'events do not count as records or money');
  await nav('캘린더');
  await agenda.getByText('식사 약속').tap();
  page.once('dialog', d => d.accept());
  await button('일정 삭제').tap();
  await closeDialog();
  assert.doesNotMatch(await agenda.innerText(), /식사 약속/);
  await nav('설정');
  await page.getByText('v' + APP_VERSION, {exact:true}).waitFor();
  await button('지출', page.locator('.home-priority')).tap();
  await page.locator('.settings-section-toggle').filter({hasText:'내 데이터'}).tap();
  await page.locator('.recovery-row').filter({hasText:'휴지통'}).tap();
  await button('복구', page.locator('.recovery-item')).tap();
  await page.locator('.recovery-item').waitFor({state:'detached'});
  await nav('홈');
  assert.equal(await home.locator('.journal-finance h2').innerText(), '지출');
  await nav('캘린더');
  await agenda.getByText('식사 약속').waitFor();
  await day(12).tap();
  await button('기록 추가', agenda).tap();
  await page.locator('.quick-add-sheet [data-category-id="idea"]').tap();
  const form = page.locator('.record-modal');
  assert.equal(await form.locator('input[type=date]').first().inputValue(), '2026-12-12');
  await form.locator('.field').filter({hasText:/^제목/}).locator('input').fill('달력에서 메모');
  await button('저장', form).tap();
  await form.waitFor({state:'detached'});
  await agenda.getByText('달력에서 메모').tap();
  await page.goBack();
  await agenda.getByText('달력에서 메모').waitFor();
  await day(13).tap();
  await nav('빠른 추가');
  await page.locator('.quick-add-sheet [data-category-id="workMeal"]').tap();
  assert.equal(await form.locator('input[type=date]').first().inputValue(), '2026-12-13');
  await page.goBack();
  await form.waitFor({state:'detached'});
  await day(14).tap();
  await nav('빠른 추가');
  await page.locator('.quick-add-sheet [data-category-id="video"]').tap();
  assert.equal(await form.locator('input[type=date]').first().inputValue(), '2026-12-14');
  await form.locator('input[type=date]').first().fill('2026-12-15');
  assert.equal(await form.locator('input[type=date]').nth(1).inputValue(), '2026-12-15');
  await page.goBack();
  await form.waitFor({state:'detached'});
  await button('일정 추가').tap();
  await dialog.getByLabel('일정 제목').fill('계정 A 입력 중');
  await page.evaluate(() => window.switchAccount('B'));
  await home.getByText(/사용자B님의 기록/).waitFor();
  await nav('캘린더');
  await agenda.getByText('다른 계정의 일정').waitFor();
  assert.doesNotMatch(await cal.innerText(), /필라테스|겨울의 레시피|계정 A/);
  await day(18).tap();
  assert.doesNotMatch(await agenda.innerText(), /식사 약속/);
  await page.evaluate(() => window.switchAccount('A'));
  await home.getByText(/사용자A님의 기록/).waitFor();
  await nav('캘린더');
  await day(18).tap();
  await agenda.getByText('식사 약속').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: private calendars, record projection, day selection, create, edit, delete, recovery, finance exclusion, account switch and responsive layouts.');
} catch (err) {
  await page?.screenshot({ path:'test-results/calendar-failure.png' });
  throw err;
} finally {
  await browser?.close();
  await server.close();
}
