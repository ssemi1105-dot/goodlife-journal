import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const server = await createServer({
  envFile: false,
  logLevel: 'silent',
  server: { host: '127.0.0.1', port: 5202, strictPort: false },
  plugins: [{
    name: 'isolated-category-values',
    enforce: 'pre',
    load(id) {
      if (id.replaceAll('\\', '/').endsWith('/src/lib/supabaseClient.js')) return `
        export const SUPABASE_URL = 'https://category-values.invalid', SUPABASE_ANON_KEY = 'fixture';
        export const isSupabaseConfigured = true, SUPABASE_AUTH_STORAGE_KEY = 'fixture';
        export const supabase = { functions: { async invoke(name, { body }) {
          if (name !== 'tmdb-search') throw new Error('Unexpected fixture request');
          const movie = body.query === '테스트 영화';
          return { data: { results: [{ title: body.query, id: movie ? 101 : 102, mediaType: movie ? 'movie' : 'tv' }] } };
        } } };`;
    },
  }],
});

async function checkValues(browser, width) {
  const context = await browser.newContext({
    viewport: { width, height: 844 }, isMobile: true, hasTouch: true,
    serviceWorkers: 'block', timezoneId: 'Asia/Seoul', reducedMotion: 'reduce',
  });
  const base = server.resolvedUrls.local[0];
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(base).origin || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
    if (url.hostname === 'cdn.jsdelivr.net' && route.request().resourceType() === 'stylesheet') {
      return route.fulfill({ contentType: 'text/css', body: '' });
    }
    if (['api.open-meteo.com', 'archive-api.open-meteo.com'].includes(url.hostname)) {
      return route.fulfill({ json: { daily: { weathercode: [0], temperature_2m_max: [23], temperature_2m_min: [15] } } });
    }
    errors.push('Unexpected request to ' + url.hostname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const modal = page.locator('.record-modal');
  const input = label => modal.locator('.field').filter({ hasText: new RegExp('^' + label) }).locator('input');
  const button = name => modal.getByRole('button', { name, exact: true });
  const open = category => page.evaluate(id => window.fixture.openForm(id), category);
  const edit = record => page.evaluate(id => window.fixture.editRecord(id), record.id);
  async function save() {
    await modal.locator('button[type="submit"]').tap();
    await modal.waitFor({ state: 'detached' });
    return page.evaluate(() => window.fixture.saved);
  }
  async function capture(stage, target) {
    await target.scrollIntoViewIfNeeded();
    const overflow = await modal.locator('.record-form-body').evaluate(body => body.scrollWidth > body.clientWidth + 1);
    assert.equal(overflow, false, `${stage} overflow at ${width}px`);
    await page.screenshot({ path: `test-results/category-${stage}-${width}.png` });
  }

  try {
    await page.goto(base + 'tests/ui.html');
    await page.locator('.journal-home').waitFor();
    await open('dining');
    await input('가게명').fill('모의 식당');
    await button('더치페이').tap();
    await modal.getByPlaceholder('메뉴명').fill('정식');
    await modal.getByPlaceholder('단가').fill('10000');
    await modal.getByPlaceholder('수량').fill('3');
    await input('더치페이 인원수').fill('3');
    const settlement = modal.locator('.dining-settlement');
    assert.match(await settlement.innerText(), /30,000원/);
    assert.match(await settlement.innerText(), /10,000원/);
    await capture('dining', settlement);
    const dinner = await save();
    assert.equal(dinner.amount, 10000);
    assert.equal(dinner.data.diningTotal, 30000);
    await edit(dinner);
    const customAmount = modal.getByLabel('내 부담금 직접 입력');
    await customAmount.fill('7600');
    assert.equal((await save()).amount, 7600);
    await edit(dinner);
    assert.equal(await customAmount.inputValue(), '7600');
    await customAmount.fill('0');
    assert.equal((await save()).amount, 0);
    for (const [relation, expense] of [['얻어먹음', 0], ['내가쏨', 30000]]) {
      await edit(dinner);
      await button(relation).tap();
      assert.equal(await input('더치페이 인원수').count(), 0);
      const saved = await save();
      assert.equal(saved.amount, expense);
      assert.equal(saved.data.diningTotal, 30000);
    }

    // Start with a range to make hidden stale dates observable after selecting a film.
    const dates = modal.locator('.date-range-field input');
    const title = modal.getByPlaceholder('작품명 검색');
    const result = modal.locator('.tmdb-results button');
    await open('video');
    await dates.first().fill('2026-03-03');
    await dates.last().fill('2026-03-07');
    await title.fill('테스트 영화');
    await result.filter({ hasText: '테스트 영화' }).tap();
    assert.equal(await dates.count(), 0);
    for (const date of ['2026-04-09', '2026-05-12']) {
      const watched = modal.locator('input[type="date"]');
      await watched.fill(date);
      await capture('film', watched);
      const film = await save();
      assert.deepEqual([film.occurred_on, film.data.date, film.data.startDate, film.data.endDate], Array(4).fill(date));
      if (date === '2026-04-09') await edit(film);
    }

    await open('video');
    await title.fill('테스트 드라마');
    await result.filter({ hasText: '테스트 드라마' }).tap();
    const drama = modal.locator('.field').filter({ hasText: /^대분류/ }).getByRole('button', { name: '드라마', exact: true });
    if (!(await drama.evaluate(el => el.classList.contains('is-selected')))) await drama.tap();
    await dates.first().fill('2026-06-01');
    await dates.last().fill('2026-06-19');
    const series = await save();
    await edit(series);
    assert.equal(await dates.first().inputValue(), '2026-06-01');
    assert.equal(await dates.last().inputValue(), '2026-06-19');
    const reopened = await save();
    assert.deepEqual([reopened.occurred_on, reopened.data.startDate, reopened.data.endDate], ['2026-06-01', '2026-06-01', '2026-06-19']);

    await open('overseasTravel');
    await input('국가').fill('일본');
    await input('항공권').fill('300000');
    await input('숙소 비용').fill('200000');
    await modal.getByPlaceholder('예: JPY, USD').fill('JPY');
    await modal.getByPlaceholder('지출 항목').fill('교통비');
    await modal.locator('.line-item-main input[type="number"]').fill('1000');
    const total = modal.locator('#travel-krw');
    const rate = modal.locator('#travel-rate');
    await rate.fill('9.5');
    assert.equal(await total.inputValue(), '509500');
    await capture('travel', modal.locator('.travel-payment'));
    const trip = await save();
    assert.equal(trip.amount, 509500);
    await edit(trip);
    await total.fill('498000');
    await input('숙소 비용').fill('220000');
    assert.equal(await total.inputValue(), '498000');
    assert.equal((await save()).amount, 498000);
    await edit(trip);
    assert.equal(await total.inputValue(), '498000');
    await button('자동 계산').tap();
    assert.equal(await total.inputValue(), '529500');
    const auto = await save();
    assert.equal(auto.amount, 529500);
    await edit(auto);
    await modal.getByPlaceholder('예: JPY, USD').fill('USD');
    assert.equal(await rate.inputValue(), '');
    assert.equal(await total.inputValue(), '');
    await modal.locator('button[type="submit"]').tap();
    await modal.getByRole('alert').filter({ hasText: /환율/ }).waitFor();
    await rate.fill('1300.5');
    await modal.locator('.line-item-main input[type="number"]').fill('2.25');
    assert.equal(await total.inputValue(), '522926');
    assert.equal((await save()).amount, 522926);
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({ path: `test-results/category-failure-${width}.png` });
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  await mkdir('test-results', { recursive: true });
  await server.listen();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  for (const width of [320, 390]) await checkValues(browser, width);
  console.log('Category values passed at 320/390px: meal shares, film dates, series ranges and travel conversion. Mock services only.');
} finally {
  await browser?.close();
  await server.close();
}
