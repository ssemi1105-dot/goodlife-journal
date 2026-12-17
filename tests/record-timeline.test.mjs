import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildRecordTimeline, timelineDateLabel } from '../src/utils/recordTimeline.js';

const entry = (id, category_id, occurred_on, data = {}, created_at = '') =>
  ({ id, category_id, occurred_on, data, created_at });
const ids = rows => rows.map(({ record }) => record.id);

test('timeline sorts by occurrence, then created instant across offsets, then ID without mutating records', () => {
  const records = [
    entry('c', 'meeting', '2026-04-02', { date: '2026-04-05' }, '2026-04-05T17:00:00+09:00'),
    entry('e', 'workout', '2026-04-01', {}, '2026-12-01T03:00:00Z'),
    entry('d', 'meeting', '2026-04-05', {}, '2026-04-05T08:00:00Z'),
    entry('a', 'workout', '2026-04-05', {}, '2026-04-05T08:03:00Z'),
    entry('b', 'meeting', '2026-04-05'),
  ];
  const copy = structuredClone(records);
  const { rows, byCategory } = buildRecordTimeline(records);
  assert.deepEqual(ids(rows), ['a', 'd', 'c', 'b', 'e']);
  assert.deepEqual(ids(byCategory.get('meeting')), ['d', 'c', 'b']);
  assert.strictEqual(rows[2].record, records[0], 'actions receive the original record');
  assert.deepEqual(records, copy);
});

test('timeline shows one row per multi-day record and uses the same occurrence rules as calendar', () => {
  const { rows } = buildRecordTimeline([
    entry('trip', 'domesticTravel', '2026-04-12', { startDate: '2026-04-03', endDate: '2026-04-12' }),
    entry('stock', 'investment', '2026-02-01', { recordType: 'sell', sellDate: '2026-04-02' }),
    entry('movie', 'video', '2026-04-28', { mediaType: '영화', date: '2026-04-01', startDate: '2026-04-18' }),
    entry('leave', 'annual_leave', '2026-01-01', { recordType: 'use', date: '2026-04-04' }),
  ]);
  assert.deepEqual(rows.map(row => [row.record.id, row.period]), [
    ['leave', '2026-04-04'], ['trip', '2026-04-03'], ['stock', '2026-04-02'], ['movie', '2026-04-01'],
  ]);
});

test('partial dates follow known dates in their period, with undated records last', () => {
  const { rows } = buildRecordTimeline([
    entry('annual', 'annual_leave', '2026-01-01', { recordType: 'grant', year: 2026 }),
    entry('missing', 'idea', null),
    entry('old', 'idea', '2025-12-31'),
    entry('jan', 'kpass', '2026-01-01', { yearMonth: '2026-01' }),
    entry('leap', 'idea', '2026-02-29'),
    entry('first', 'kpass', '2026-01-01', { date: '2026-01-01' }),
    entry('feb', 'kpass', '2026-02-01'),
    entry('jan2', 'kpass', '2026-01-02'),
  ]);
  assert.deepEqual(rows.map(row => [row.record.id, row.period]), [
    ['feb', '2026-02'], ['jan2', '2026-01-02'], ['first', '2026-01-01'], ['jan', '2026-01'],
    ['annual', '2026'], ['old', '2025-12-31'], ['missing', ''], ['leap', ''],
  ]);
  assert.equal(timelineDateLabel('2026-01-01', '2026-01-01'), '오늘 · 1월 1일 (목)');
  assert.equal(timelineDateLabel('2026-01-01', '2027-01-01'), '2026년 1월 1일 (목)');
  assert.equal(timelineDateLabel('2026-01'), '2026년 1월 · 일자 미기록');
  assert.equal(timelineDateLabel('2026'), '2026년 · 연간 기록');
  assert.equal(timelineDateLabel(''), '날짜 미기록');
});

test('timeline accepts only supported journal categories, never internal records or events', () => {
  const rows = ['__calendar_event', '__tft_day', '__trash', '__settings', 'unknown', 'toString', '__proto__']
    .map(id => entry(id, id, '2026-12-17'));
  const timeline = buildRecordTimeline([...rows, entry('visible', 'game', '2026-12-17')]);
  assert.deepEqual(ids(timeline.rows), ['visible']);
  assert.deepEqual([...timeline.byCategory.keys()], ['game']);
  assert.deepEqual(buildRecordTimeline().rows, []);
});
