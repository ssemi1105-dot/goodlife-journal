import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'vite';
import { APP_VERSION } from '../src/lib/appVersion.js';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
// Distinct local thumbnails make cover selection observable without uploading a file.
const image = (art, height = 90) => 'data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90" width="120" height="' + height + '">' + art + '</svg>');
const photos = {
  'A/coast.jpg': image(`
    <path fill="#8bdcff" d="M0 0h120v90H0z"/><circle fill="#fff6ab" cx="83" cy="23" r="13"/>
    <path fill="#579ab3" d="M0 57 47 13 92 60Z"/><path fill="#23665a" d="M0 19 66 64H0Z"/>
    <path fill="#1095c2" d="M0 55h120v35H0z"/><path fill="#5ee1d8" d="M0 64Q50 85 120 62V90H0Z"/>
    <path fill="#fce0af" d="M0 69Q39 71 78 90H0Z"/><path stroke="#fff" stroke-width="3" d="M67 63h19m-9 13h23"/>`),
  'A/cafe/lunch.jpg': image(`
    <path fill="#de9753" d="M0 0h120v90H0z"/><circle fill="#fff7dd" cx="56" cy="45" r="42"/>
    <circle fill="#c33d2d" cx="56" cy="45" r="32"/><circle fill="#f4b433" cx="56" cy="45" r="26"/>
    <path fill="#388539" d="M21 27Q51 20 45 50 23 50 21 27M62 78Q55 53 86 55 85 77 62 78"/>
    <circle fill="white" cx="60" cy="40" r="20"/><circle fill="#ff9a00" cx="60" cy="40" r="11"/>`),
  'A/club/friends.jpg': image(`
    <path fill="#34315e" d="M0 0h120v90H0z"/><path stroke="#fbe3ab" stroke-width="2" fill="none" d="M0 3Q50 30 120 3"/>
    <g fill="#ffe697"><circle cx="18" cy="13" r="5"/><circle cx="49" cy="19" r="5"/><circle cx="84" cy="17" r="5"/><circle cx="111" cy="9" r="5"/></g>
    <g stroke="#fff1d3" stroke-width="4" fill="#ffac4a">
      <path d="M14 42 54 28 73 80 33 94Z"/><path d="M65 28 105 42 87 94 47 80Z"/>
    </g><path stroke="white" stroke-width="12" d="M14 40 54 26M65 26 105 40"/>`),
  'B/winter.jpg': image('<path fill="#4787c4" d="M0 0h120v90H0z"/><path fill="#fff" d="M0 90 60 8 120 90Z"/>', 180),
  'A/january.jpg': image('<path fill="#ffe9c2" d="M0 0h120v90H0z"/><circle fill="#f27640" cx="60" cy="56" r="31"/>'),
};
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
        seed('meal', 'workMeal', '2026-12-17', '구내식당', 9200, { restaurant:'구내식당',
          companyMealPaymentType:'법인카드', menuItems:[{name:'제육볶음 정식', amount:9200}] });
        seed('b', 'video', '2026-12-17', '겨울의 레시피', 0, { mediaType:'드라마', episodeEnd:6 });
        seed('c', 'shopping', '2026-12-17', '마트 장보기', 23400, { store:'마트 장보기', productItems:[{name:'식료품', amount:23400}] });
        seed('d', 'domesticTravel', '2026-12-05', '강릉 여행', 312000,
          { region:'강릉', startDate:'2026-12-05', endDate:'2026-12-07', photoPath:'A/coast.jpg' });
        seed('cafe', 'dining', '2026-12-06', '바닷가 식당', 16000,
          { restaurant:'바닷가 식당', photos:[{path:'A/cafe/lunch.jpg'}] });
        seed('year-end', 'meeting', '2026-12-17', '독서회 송년회', 0,
          { meetingName:'독서회 송년회', place:'성수동', photos:[{path:'A/club/friends.jpg'}, {path:'A/club/second.jpg'}] });
        // The editable date wins over a stale occurred_on index.
        seed('next', 'meeting', '2026-12-14', '동창 모임', 0, { date:'2026-12-23', meetingName:'동창 모임' });
        seed('bad', 'idea', '2026-12-09', '다시 볼 전시', 0, { photoPath:'B/winter.jpg' });
        seed('winter', 'idea', '2026-12-17', '겨울 산행', 0,
          { photoPath:'A/club/friends.jpg', photos:[{path:'B/winter.jpg'}] }, 'B');
        seed('e', 'subscription', '2026-11-21', '영화', 13500, { monthlyCost:13500, billingDay:'21', active:true, service:'영화' });
        seed('f', '__calendar_event', '2026-12-17', '필라테스 수업', 0,
          { endDate:'2026-12-17', startTime:'20:00', endTime:'21:00', memo:'' });
        seed('g', '__calendar_event', '2026-12-17', '다른 계정의 일정', 0, { endDate:'2026-12-17' }, 'B');
        seed('new-year', '__calendar_event', '2026-12-31', '연말 휴가', 0, { endDate:'2027-01-03' });
        seed('jan-buy', 'shopping', '2027-01-03', '새해 장보기', 7200,
          { store:'새해 장보기', productItems:[{name:'과일', amount:7200}], photoPath:'A/january.jpg' });
        seed('music', 'subscription', '2026-11-03', '음악', 8900,
          { monthlyCost:8900, billingDay:'3', active:true, service:'음악' });
        for (const day of [1,2,3,5,7,8,9,10,11,12,14,15,16]) {
          seed('run'+day, 'workout', '2026-12-'+String(day).padStart(2,'0'), '퇴근 후 러닝', 0, {distanceKm:4});
        }
        const covers = ${JSON.stringify(photos)};
        window.signed = [];
        export const supabase = {
          auth: { getSession: async () => ({data:{session:null}}) },
          storage: { from: () => ({
            async createSignedUrls(paths) {
              window.signed.push(...paths);
              return { data: paths.map(path => ({ path, signedUrl:covers[path] })) };
            }
          }) },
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
  const grid = cal.locator('.calendar-grid');
  const day = d => grid.locator('[data-day="' + (typeof d === 'number' ? '2026-12-' + String(d).padStart(2,'0') : d) + '"]');
  const weeks = async first => {
    await page.waitForFunction(first => document.querySelector('.calendar-grid [data-day]')?.dataset.day === first, first);
    const start = Date.parse(first + 'T00:00:00Z');
    const expected = Array.from({ length: 21 }, (_, n) => new Date(start + n * 86400000).toISOString().slice(0, 10));
    assert.deepEqual(await grid.locator('[data-day]').evaluateAll(cells => cells.map(cell => cell.dataset.day)), expected);
    assert.equal(await grid.locator('[data-day][aria-pressed=true]').count(), 1);
  };
  const swipe = async direction => {
    await grid.scrollIntoViewIfNeeded();
    const bounds = await grid.boundingBox();
    const session = await context.newCDPSession(page);
    try {
      const point = progress => ({
        x: bounds.x + bounds.width * (0.5 + direction * (progress - 0.5) * 0.6),
        y: bounds.y + bounds.height * 0.55,
      });
      await session.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[point(0)] });
      for (const step of [0.25, 0.5, 0.75, 1]) {
        await session.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[point(step)] });
      }
      await session.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    } finally {
      await session.detach();
    }
  };
  const cover = async (d, path) => {
    const photo = day(d).locator('.calendar-photo img');
    await photo.waitFor();
    assert.equal(await photo.getAttribute('src'), photos[path], 'wrong cover for day ' + d);
    await photo.evaluate(img => img.decode());
    assert.ok(await photo.evaluate(img => {
      const size = img.getBoundingClientRect(), cell = img.closest('[data-day]').getBoundingClientRect();
      return size.width > 0 && size.height > 0 && size.left >= cell.left - 1 && size.right <= cell.right + 1
        && size.top >= cell.top - 1 && size.bottom <= cell.bottom + 1;
    }), 'a portrait or landscape photo stays inside its day cell');
  };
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
  await upcoming.getByText('독서회 송년회').waitFor();
  const nextMeeting = upcoming.locator('.upcoming-item').filter({ hasText:'동창 모임' });
  assert.match(await nextMeeting.innerText(), /12\.23/);
  assert.equal(await nextMeeting.locator('.calendar-meeting').count(), 1);
  assert.doesNotMatch(await upcoming.innerText(), /다른 계정/);
  await shot('upcoming');
  await upcoming.getByText('영화 결제').tap();
  await weeks('2026-12-13');
  assert.equal(await day(21).getAttribute('aria-pressed'), 'true');
  await nav('홈');
  await button('다가오는 일정').tap();
  await nextMeeting.tap();
  await agenda.getByText('동창 모임', { exact:true }).waitFor();
  assert.equal(await day(23).getAttribute('aria-pressed'), 'true');
  assert.equal(await day(14).locator('.calendar-meeting').count(), 0);
  await nav('홈');
  await button('오늘의 캘린더 열기').tap();
  await agenda.getByText('필라테스 수업').waitFor();
  await weeks('2026-12-06');
  assert.match(await agenda.locator('header').innerText(), /12월 17일 목요일/);
  assert.equal(await day(17).getAttribute('aria-current'), 'date');
  assert.equal(await agenda.locator('.record-card').count(), 4);
  assert.equal(await agenda.getByText('독서회 송년회', { exact:true }).count(), 1);
  assert.match(await day(17).getAttribute('aria-label'), /기록 4건, 일정 1건.*모임.*사진/);
  assert.equal(await day(17).locator('.calendar-mint').count(), 1);
  assert.equal(await day(16).locator('.calendar-dot').count(), 1);
  await day(17).locator('.calendar-meeting').waitFor();
  await day(23).locator('.calendar-meeting').waitFor();
  await cover(6, 'A/cafe/lunch.jpg');
  await cover(7, 'A/coast.jpg');
  await cover(17, 'A/club/friends.jpg');
  assert.equal(await day(17).locator('.calendar-markers .calendar-dot').count(), 0);
  assert.equal(await day(6).locator('.calendar-dot').count(), 0, 'photo replaces the plain record marker');
  assert.equal(await day(9).locator('img').count(), 0, 'foreign upload is hidden');
  assert.doesNotMatch(await day(9).getAttribute('aria-label'), /사진/);
  const expectedCovers = ['A/cafe/lunch.jpg', 'A/club/friends.jpg', 'A/coast.jpg'];
  assert.deepEqual(await page.evaluate(() => window.signed.slice().sort()), expectedCovers,
    'only the three private covers are signed, once per distinct path');
  assert.match(await agenda.innerText(), /6화/);
  assert.match(await agenda.locator('header').innerText(), /23,400원/);
  assert.doesNotMatch(await cal.innerText(), /다른 계정/);
  for (const width of [390,320,768]) {
    await page.setViewportSize({ width, height: 844 });
    assert.deepEqual(await overflow(cal), [], 'calendar overflow ' + width);
    await shot(String(width));
  }
  const togglePhotos = button('달력에 사진 표시');
  await togglePhotos.tap();
  assert.equal(await togglePhotos.getAttribute('aria-pressed'), 'false');
  assert.equal(await cal.locator('.calendar-grid img').count(), 0);
  assert.equal(await day(17).locator('.calendar-meeting').count(), 1);
  assert.equal(await day(17).locator('.calendar-dot').count(), 0);
  assert.equal(await day(6).locator('.calendar-dot').count(), 1);
  await togglePhotos.tap();
  await cover(17, 'A/club/friends.jpg');
  assert.deepEqual(await page.evaluate(() => window.signed.slice().sort()), expectedCovers);
  await page.setViewportSize({ width:320, height:700 });
  await button('이전 주', cal).tap();
  await weeks('2026-11-29');
  await cover(5, 'A/coast.jpg');
  await button('다음 주', cal).tap();
  await weeks('2026-12-06');
  await day(6).tap();
  await weeks('2026-12-06');
  assert.match(await agenda.innerText(), /강릉/);
  assert.doesNotMatch(await agenda.locator('header').innerText(), /312,000/);
  await day(21).tap();
  await weeks('2026-12-06');
  assert.match(await agenda.innerText(), /13,500원 예정/);
  assert.doesNotMatch(await agenda.locator('header').innerText(), /지출/);
  await button('오늘', cal).tap();
  await swipe(-1);
  await weeks('2026-12-13');
  await swipe(1);
  await weeks('2026-12-06');
  await button('월간', cal).tap();
  await day(31).waitFor();
  assert.equal(await grid.locator('[data-day]').count(), 31);
  assert.equal(await grid.locator('img').count(), 0);
  assert.equal(await day(17).locator('.calendar-meeting').count(), 1);
  assert.equal(await day(17).locator('.calendar-mint').count(), 1);
  assert.deepEqual(await overflow(cal), [], 'compact month at 320px');
  await shot('compact-320');
  await button('다음 달', cal).tap();
  await day('2027-01-31').waitFor();
  assert.equal(await grid.locator('img').count(), 0);
  assert.equal(await day('2027-01-03').locator('.calendar-mint').count(), 1);
  await button('이전 달', cal).tap();
  await day(31).tap();
  await button('3주', cal).tap();
  await weeks('2026-12-20');
  assert.equal(await day(31).getAttribute('aria-pressed'), 'true');
  assert.match(await agenda.innerText(), /연말 휴가/);
  const jan3 = day('2027-01-03');
  await cover('2027-01-03', 'A/january.jpg');
  assert.equal(await jan3.locator('.calendar-mint').count(), 1);
  assert.match(await jan3.getAttribute('aria-label'), /기록 1건, 일정 2건.*사진/);
  await jan3.tap();
  await weeks('2026-12-20');
  await button('2027년 1월', cal).waitFor();
  assert.match(await agenda.locator('header').innerText(), /1월 3일 일요일/);
  assert.match(await agenda.locator('header').innerText(), /7,200원/);
  assert.match(await agenda.innerText(), /연말 휴가/);
  assert.match(await agenda.innerText(), /음악 결제/);
  assert.match(await agenda.innerText(), /8,900원 예정/);
  assert.deepEqual(await overflow(cal), [], 'three weeks spanning New Year at 320px');
  await shot('new-year-320');
  await button('오늘', cal).tap();
  await weeks('2026-12-06');
  assert.equal(await day(17).getAttribute('aria-pressed'), 'true');
  await day(18).tap();
  assert.match(await agenda.locator('header').innerText(), /12월 18일 금요일/);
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
  await button('오늘', cal).tap();
  await day(20).tap();
  await button('기록 추가', agenda).tap();
  await page.locator('.quick-add-sheet [data-category-id="meeting"]').tap();
  assert.equal(await form.locator('input[type=date]').first().inputValue(), '2026-12-20');
  await form.locator('.field').filter({hasText:/^모임명/}).locator('input').fill('달력에서 추가한 모임');
  await button('저장', form).tap();
  await form.waitFor({state:'detached'});
  await agenda.getByText('달력에서 추가한 모임', { exact:true }).waitFor();
  assert.equal(await day(20).getAttribute('aria-pressed'), 'true');
  await day(20).locator('.calendar-meeting').waitFor();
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
  assert.doesNotMatch(await cal.innerText(), /필라테스|겨울의 레시피|독서회 송년회|계정 A/);
  await cover(17, 'B/winter.jpg');
  assert.equal(await cal.locator('.calendar-grid img').count(), 1);
  assert.equal(await cal.locator('.calendar-grid .calendar-meeting').count(), 0);
  await day(18).tap();
  assert.doesNotMatch(await agenda.innerText(), /식사 약속/);
  await page.evaluate(() => window.switchAccount('A'));
  await home.getByText(/사용자A님의 기록/).waitFor();
  await nav('캘린더');
  await cover(17, 'A/club/friends.jpg');
  assert.equal(await page.evaluate(() => window.signed.filter(path => path === 'A/club/friends.jpg').length), 2,
    'returning to A obtains a fresh session URL');
  await day(20).tap();
  await agenda.getByText('달력에서 추가한 모임', { exact:true }).waitFor();
  await day(18).tap();
  await agenda.getByText('식사 약속').waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS: three-week and month navigation, swipes, New Year reminders, private photos, events, recovery, finance and mobile layouts.');
} catch (err) {
  await page?.screenshot({ path:'test-results/calendar-failure.png' });
  throw err;
} finally {
  await browser?.close();
  await server.close();
}
