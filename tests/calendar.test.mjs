import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'vite';

let server, categories, buildCalendarMonth, isReminderDay, recordDateRange, recordDateSeed, upcomingItems;
before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ CATEGORIES: categories } = await server.ssrLoadModule('/src/data/categoryDefinitions.js'));
  ({ buildCalendarMonth, upcomingItems } = await server.ssrLoadModule('/src/utils/calendar.js'));
  ({ isReminderDay, recordDateRange, recordDateSeed } = await server.ssrLoadModule('/src/utils/calendarDates.js'));
});
after(async () => { await server?.close(); });

const today = '2026-12-17';
const entry = (category, date, data = {}, amount = 0) => ({
  id: category + ':' + date, category_id: category, occurred_on: date, data, amount,
});
const month = (rows, settings = {}, target = '2026-12') => buildCalendarMonth(rows, settings, target, today);

test('all categories use the chosen day, including hidden ones, preserving the exact original row', () => {
  const rows = categories.map(({ id }) => entry(id, today, recordDateSeed(id, today)));
  const original = structuredClone(rows);
  const { days, undated } = month(rows, { hidden_categories: ['workMeal', 'video'] });
  assert.deepEqual(undated, []);
  assert.deepEqual(Object.keys(days), [today]);
  assert.equal(days[today].records.length, categories.length);
  rows.forEach((r, i) => {
    assert.equal(days[today].records[i], r);
    assert.deepEqual(recordDateRange(r), { start: today, end: today });
  });
  assert.deepEqual(rows, original);
});

test('new record seeds preserve selected year and month without locking the investment form into a trade', () => {
  const date = '2028-02-09';
  assert.deepEqual(recordDateSeed('kpass', date), { date, yearMonth: '2028-02' });
  assert.deepEqual(recordDateSeed('annual_leave', date), { date, year: '2028', recordType: 'use' });
  assert.deepEqual(recordDateSeed('subscription', date), { date, billingDay: '9', active: true });
  for (const id of ['overseasTravel', 'domesticTravel', 'fishing', 'video']) {
    assert.deepEqual(recordDateSeed(id, date), { date });
  }
  assert.deepEqual(recordDateSeed('investment', date), { date });
  assert.equal(recordDateSeed('annual_leave', '2026-02-29'), null);
});

test('upcoming schedule counts an ongoing event once and includes alerts across short months', () => {
  const events = [
    entry('__calendar_event', '2026-02-01', { date: '2026-02-01', endDate:'2026-02-28', title:'휴가' }),
    entry('__calendar_event', '2026-02-28', { date: '2026-02-28', endDate:'2026-03-02', title:'강릉' }),
    entry('__calendar_event', '2026-04-01', { date: '2026-04-01', title:'다음 달' }),
  ];
  const items = upcomingItems([], events, { reminder_settings: { salary: { enabled:true, day:'1' } } }, '2026-02-27');
  assert.deepEqual(items.map(item => [item.date, item.title]), [
    ['2026-02-27', '휴가'], ['2026-02-28', '강릉'], ['2026-03-01', '월급날'],
  ]);
});

test('meetings follow the date on their card and appear once in the 30-day schedule, even on busy days', () => {
  const old = entry('meeting', '2026-11-20', { date: today, meetingName: '동창 모임' }, 10000);
  const last = { ...entry('meeting', '2027-01-15'), title: '연초 모임' };
  const rows = [
    entry('workMeal', today), entry('shopping', today), entry('video', today), old, last,
    entry('meeting', '2026-12-16'), entry('meeting', '2027-01-16'),
    entry('__trash', today, { meetingName: '삭제한 모임' }),
  ];
  const day = month(rows, { hidden_categories: ['meeting'] }).days[today];
  assert.equal(day.records.length, 4);
  assert.equal(day.records.at(-1), old);
  assert.equal(day.expense, 10000);
  assert.deepEqual(month(rows, {}, '2026-11').days, {});
  assert.deepEqual(upcomingItems(rows, [], {}, today).map(item => [item.date, item.title, item.meeting]), [
    [today, '동창 모임', true], ['2027-01-15', '연초 모임', true],
  ]);
});

test('a corrected, trashed or restored record moves immediately on the next projection', () => {
  const record = entry('shopping', today, {}, 1000);
  const edited = { ...record, occurred_on: '2026-12-18', amount: 1500 };
  assert.equal(month([record]).days[today].expense, 1000);
  const updated = month([edited]);
  assert.equal(updated.days[today], undefined);
  assert.equal(updated.days['2026-12-18'].expense, 1500);
  assert.deepEqual(month([{ ...edited, category_id: '__trash' }]).days, {});
  assert.equal(month([edited]).days['2026-12-18'].records[0], edited);
});

test('day totals use personal dining share, actual income and the user finance modes', () => {
  const rows = [
    entry('workMeal', today, { companyMealPaymentType: '법인카드' }, 9000),
    entry('video', today, { mediaType: '영화' }, 5500),
    entry('dining', today, { payRelation: '더치페이', peopleCount: 3 }, 30000),
    { ...entry('salary', today), income_amount: 3500000 },
    entry('workout', today, { distanceMeters: 4500 }),
  ];
  const normal = month(rows).days[today];
  assert.equal(normal.records.length, 5);
  assert.equal(normal.expense, 10000);
  assert.equal(normal.income, 3500000);
  const custom = month(rows, { finance_modes: { workMeal: 'expense', video: 'income', salary: 'excluded' } }).days[today];
  assert.equal(custom.expense, 19000);
  assert.equal(custom.income, 5500);
});

test('multi-day trips, fishing and series cross years, with charges only on day one', () => {
  const startDate = '2026-12-31', endDate = '2027-01-02';
  const rows = [
    entry('domesticTravel', today, { startDate, endDate }, 10000),
    entry('overseasTravel', today, { startDate, endDate }, 40000),
    entry('fishing', today, { startDate, endDate }, 5000),
    entry('video', today, { mediaType: '드라마', watchPeriod: { start: startDate, end: endDate } }),
  ];
  const dec = month(rows).days;
  assert.deepEqual(Object.keys(dec), [startDate]);
  assert.equal(dec[startDate].expense, 55000);
  const jan = month(rows, {}, '2027-01').days;
  assert.deepEqual(Object.keys(jan), ['2027-01-01', endDate]);
  for (const day of Object.values(jan)) {
    assert.deepEqual(day.records, rows);
    assert.equal(day.expense, 0);
  }
});

test('a movie ignores stale series dates, sold investments prefer sellDate, leave uses its chosen date', () => {
  const rows = [
    entry('video', '2026-11-12', { title: { tmdbMediaType: 'movie' }, date: today, startDate: '2026-11-12', endDate: '2026-12-29' }),
    entry('investment', '2026-11-12', { recordType: 'sold', sellDate: today }),
    entry('annual_leave', '2026-01-01', { recordType: 'use', date: today, days: 0.5 }),
    entry('kpass', '2026-11-01', { yearMonth: '2026-11', date: today }),
  ];
  const { days } = month(rows);
  assert.deepEqual(Object.keys(days), [today]);
  assert.deepEqual(days[today].records, rows);
  assert.deepEqual(month(rows, {}, '2026-11'), { days: {}, undated: [] });
});

test('synthetic dates stay out of the grid and real first-of-month K-pass transactions remain visible', () => {
  const grant = entry('annual_leave', '2026-01-01', { recordType: 'grant', year: '2026', grantDays: 18 });
  const legacy = entry('kpass', '2026-12-01', { yearMonth: '2026-12' }, 25000);
  const first = entry('kpass', '2026-12-01', { yearMonth: '2026-12', date: '2026-12-01' }, 7500);
  const rows = [grant, legacy, first];
  const dec = month(rows);
  assert.deepEqual(dec.undated, [grant, legacy]);
  assert.deepEqual(dec.days['2026-12-01'].records, [first]);
  assert.equal(dec.days['2026-12-01'].expense, 7500);
  assert.deepEqual(month(rows, {}, '2026-01'), { days: {}, undated: [grant] });
  assert.deepEqual(month(rows, {}, '2027-01'), { days: {}, undated: [] });
});

test('invalid dates are never normalized into another month, and ranges are bounded by the visible month', () => {
  const trip = entry('domesticTravel', today, { startDate: '2000-01-01', endDate: '9999-12-31' }, 44000);
  const { days } = month([trip], {}, '2028-02');
  assert.equal(Object.keys(days).length, 29);
  assert.equal(days['2028-02-29'].expense, 0);
  assert.equal(recordDateRange(entry('shopping', '2028-02-30')), null);
  const reversed = entry('fishing', today, { startDate: today, endDate: '2026-11-01' });
  assert.deepEqual(recordDateRange(reversed), { start: today, end: today });
  assert.deepEqual(month([trip], {}, '2026-99'), { days: {}, undated: [] });
});

test('monthly settings clamp to the last real day in short months and respect completed and dismissed prompts', () => {
  for (const date of ['2000-02-29', '2027-02-28', '2028-02-29', '2100-02-28', '2027-04-30', '2027-05-31']) {
    assert.ok(isReminderDay('31', date), date);
  }
  assert.equal(isReminderDay('31', '2028-02-28'), false);
  assert.equal(isReminderDay(1, '2028-02-30'), false);
  for (const day of ['', null, 0, 30.5, 32, false, 'abc']) assert.equal(isReminderDay(day, today), false);
  const date = '2027-02-28';
  const config = { enabled: true, day: '31' };
  const settings = { reminder_settings: {
    salary: config, subscription: config, savings: config, dismissed: { ['savings-' + date]: true },
  } };
  const day = month([entry('salary', date)], settings, '2027-02').days[date];
  assert.deepEqual(day.reminders.map(r => r.categoryId), ['subscription']);
  assert.equal(day.expense, 0);
  assert.equal(month([], settings, '2026-11').days['2026-11-30'], undefined);
});

test('subscription projections use latest service status, avoid duplicate or past payments and never add expense', () => {
  const old = entry('subscription', '2026-11-15', { active: true, billingDay: 15, service: 'Music' }, 9000);
  const updated = entry('subscription', '2026-12-16', { active: 'true', billingDay: '31', service: ' music ', monthlyCost: 12000 }, 12000);
  const settings = { reminder_settings: { subscription: { enabled: true, day: 31 } } };
  const feb = month([updated, old], settings, '2027-02').days;
  assert.deepEqual(Object.keys(feb), ['2027-02-28']);
  const day = feb['2027-02-28'];
  assert.equal(day.reminders.length, 1);
  assert.equal(day.reminders[0].record, updated);
  assert.match(day.reminders[0].description, /12,000원 예정/);
  assert.deepEqual(day.records, []);
  assert.equal(day.expense, 0);
  const inactive = entry('subscription', '2027-01-03', { active: false, service: 'Music' });
  assert.deepEqual(month([old, inactive, updated], {}, '2027-02').days, {});
  const paid = { ...updated, occurred_on: '2027-02-28' };
  const paidDay = month([old, paid], settings, '2027-02').days['2027-02-28'];
  assert.deepEqual(paidDay.reminders, []);
  assert.equal(paidDay.expense, 12000);
  assert.deepEqual(month([old]).days, {});
});

test('maturity and next vehicle service project independently from older records with no duplicate payment', () => {
  const car = entry('vehicle', '2026-02-01', { vehicleName: '자동차', nextServiceDate: today }, 300000);
  const saving = entry('savings', '2026-03-01', { name: '저축', maturityDate: today });
  const rows = [car, saving, { ...saving, id: 'older', occurred_on: '2026-02-01' }];
  const day = month(rows).days[today];
  assert.deepEqual(day.reminders.map(p => p.record), [car, saving]);
  assert.equal(day.expense, 0);
  assert.equal(day.income, 0);
  assert.deepEqual(day.records, []);
  assert.deepEqual(buildCalendarMonth(rows, {}, '2026-12', '2026-12-18').days, {});
});
