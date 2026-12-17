import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import { eventData, projectRecord } from '../supabase/functions/google-calendar-connect/projection.mjs';

let server, categories, recordDateRange, recordDateSeed, cleanEvent;
before(async () => {
  server = await createServer({ appType: 'custom', envFile: false, server: { middlewareMode: true }, logLevel: 'silent' });
  ({ CATEGORIES: categories } = await server.ssrLoadModule('/src/data/categoryDefinitions.js'));
  ({ recordDateRange, recordDateSeed } = await server.ssrLoadModule('/src/utils/calendarDates.js'));
  ({ cleanEvent } = await server.ssrLoadModule('/src/utils/personalEvents.js'));
});
after(async () => { await server?.close(); });

const date = '2028-02-29';
const journal = (category_id, data, occurred_on = date) => ({ category_id, data, occurred_on });
const schedule = (data = {}) => journal('__calendar_event', { title: '도서관', date, ...data });
const remote = { summary: '휴일', start: { date }, end: { date: '2028-03-01' } };
const dateTime = (value, timeZone) => ({ dateTime: value, timeZone });

function compareWithApp(row) {
  const range = recordDateRange(row);
  const event = projectRecord(row);
  if (!range) return assert.equal(event, null);
  const result = eventData(event);
  assert.deepEqual({ start: result.date, end: result.endDate }, range);
  assert.deepEqual(projectRecord(schedule(result)), event);
}

test('all dated journal categories agree with the app and reject generated titles and private fields', () => {
  for (const { id, label } of categories) {
    const data = { ...recordDateSeed(id, date), memo: 'secret', photos: [{ path: 'secret' }], amount: 32000 };
    const row = { ...journal(id, data), title: '32,000원', user_id: 'secret', id: 'secret' };
    compareWithApp(row);
    assert.deepEqual(projectRecord(row), { ...remote, summary: label });
  }
  for (const id of ['__trash', '__unknown', 'toString', '__proto__', null]) {
    assert.equal(projectRecord(journal(id, { date })), null);
  }
  assert.equal(projectRecord(null), null);
});

test('legacy and multi-day records follow the same current-day rules as the in-app calendar', () => {
  const earlier = '2027-12-31', later = '2028-03-03';
  const span = { start: earlier, end: later };
  for (const row of [
    journal('meeting', { date: later }), journal('meeting', { date: '2028-02-30' }),
    journal('annual_leave', { recordType: 'grant' }), journal('annual_leave', { recordType: 'use', date: later }),
    journal('kpass', { yearMonth: '2028-02' }, '2028-02-01'), journal('kpass', { date: '2028-02-01' }),
    journal('kpass', { yearMonth: '2028-02' }), journal('kpass', { date: '2028-02-31' }),
    journal('investment', { recordType: 'sold', sellDate: later }), journal('investment', { sellDate: earlier }),
    journal('investment', { recordType: 'buy', sellDate: later }), journal('investment', { recordType: 'holding', sellDate: later }),
    journal('video', { title: { tmdbMediaType: 'movie' }, watchPeriod: span, date: later }),
    journal('video', { mediaType: '영화', startDate: earlier, endDate: later }),
    journal('video', { mediaType: '드라마', watchPeriod: span }),
    journal('fishing', { fishingPeriod: span }), journal('fishing', { startDate: later, endDate: earlier }),
    journal('domesticTravel', { travelPeriod: { start: earlier, end: '' } }),
    journal('overseasTravel', { startDate: earlier, endDate: later }),
    journal('shopping', {}, '2028-02-30'),
  ]) compareWithApp(row);
});

test('only allowlisted journal names are exported, never the raw record or a private auto-generated caption', () => {
  const meeting = journal('meeting', { meetingName: '동창회', place: '장소', attendees: ['다른 사람'], amount: 15000 });
  assert.deepEqual(projectRecord(meeting), { ...remote, summary: '모임 · 동창회' });
  assert.equal(projectRecord({ ...journal('meeting', {}), title: '연말 모임' }).summary, '모임 · 연말 모임');
  assert.equal(projectRecord(journal('video', { title: { tmdbTitle: '인셉션' } })).summary, '영상시청 · 인셉션');
  assert.equal(projectRecord(journal('workMeal', { restaurant: '한식당', menuItems: [{ amount: 9000 }] })).summary, '회사식사 · 한식당');
  for (const name of ['회비 12,000원', '점심 2만 원', 'USD 100.00', '$90', '주소\n메모', 'https://example.com/photo', 'a'.repeat(61)]) {
    assert.equal(projectRecord(journal('dining', { restaurant: name })).summary, '외식');
  }
  for (const id of ['salary', 'dream', 'hospital', 'investment', 'exercise', 'vehicle', 'idea', 'savings']) {
    const { titleField, label } = categories.find(c => c.id === id);
    const row = { ...journal(id, { [titleField]: 'secret', memo: 'secret' }), title: 'secret' };
    assert.equal(projectRecord(row).summary, label);
  }
});

test('personal all-day and overnight plans round-trip across leap days and years without a memo', () => {
  for (const item of [
    { date }, { date: '2027-12-31', endDate: date }, { date: '2027-12-31', endDate: '2028-01-01' },
    { date, startTime: '00:00', endTime: '12:15' },
    { date, endDate: '2028-03-01', startTime: '23:59', endTime: '00:00' },
  ]) {
    const input = cleanEvent({ ...item, title: '  산책  ', memo: 'secret' });
    const row = schedule(input);
    const original = structuredClone(row);
    const body = projectRecord(row);
    const { memo, ...expected } = input;
    assert.deepEqual(eventData(body), expected);
    assert.ok(!JSON.stringify(body).includes(memo));
    assert.deepEqual(row, original);
  }
  assert.deepEqual(projectRecord(schedule()), { ...remote, summary: '도서관' });
  assert.deepEqual(projectRecord(schedule({ startTime: '13:00', endTime: '13:30' })), {
    summary: '도서관', start: dateTime(date + 'T13:00:00+09:00', 'Asia/Seoul'), end: dateTime(date + 'T13:30:00+09:00', 'Asia/Seoul'),
  });
});

test('Google offsets normalize into Seoul calendar days, ignoring descriptions and other metadata', () => {
  const body = {
    summary: '  독서  ', description: 'secret', location: 'secret', status: 'confirmed', eventType: 'default',
    start: dateTime('2028-02-29T07:45:00-07:00'), end: dateTime('2028-02-29T15:30:00.000Z'),
  };
  const expected = { title: '독서', date, endDate: '2028-03-01', startTime: '23:45', endTime: '00:30' };
  assert.deepEqual(eventData(body), expected);
  assert.deepEqual(eventData({ ...body, start: dateTime(date + 'T23:45', 'Asia/Seoul') }), expected);
  assert.deepEqual(eventData({ ...body, end: dateTime(date + 'T15:30:00', 'UTC') }), expected);
  assert.equal(eventData({ ...remote, summary: undefined }).title, '(제목 없음)');
});

test('invalid, recurring, shared and unsupported events are never coerced into a plain personal event', () => {
  for (const data of [
    { date: '2027-02-29' }, { endDate: '2027-02-28' }, { endDate: '9999-12-31' },
    { startTime: '13:00' }, { endTime: '11:00' }, { startTime: '13:00', endTime: '13:00' },
    { title: '' }, { title: '가'.repeat(101) },
  ]) assert.equal(projectRecord(schedule(data)), null);
  for (const extra of [
    { status: 'cancelled' }, { eventType: 'outOfOffice' }, { recurringEventId: 'abc' }, { recurrence: ['RRULE:FREQ=DAILY'] },
    { organizer: { self: false } }, { attendees: [{}] }, { attendeesOmitted: true }, { locked: true },
    { endTimeUnspecified: true }, { summary: 'a'.repeat(101) }, { summary: {} }, { start: null }, { end: null },
    { start: { date: '2028-02-30' } }, { end: { date } }, { start: dateTime(date + 'T01:00:00Z') },
    { start: dateTime('2028-02-30T02:00:00Z'), end: dateTime('2028-03-03T01:00:00Z') },
    ...['12:00:00', '12:00:01Z', '23:14:00Z', '24:00:00Z', '12:00:00+28:00'].map(time => ({
      start: dateTime(date + 'T' + time), end: dateTime(date + 'T22:00:00Z'),
    })),
  ]) assert.equal(eventData({ ...remote, ...extra }), null, JSON.stringify(extra));
});
