import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarDates, shiftDay, weekday, swipeStep } from '../src/utils/calendarWindow.js';
import { validDate } from '../src/utils/isoDate.js';

test('three-week calendar centers the same Sunday–Saturday week for any day in it', () => {
  const days = calendarDates('2026-12-18', false);
  assert.equal(days.length, 21);
  assert.equal(days[0], '2026-12-06');
  assert.equal(days[20], '2026-12-26');
  for (const d of days.slice(7, 14)) assert.deepEqual(calendarDates(d, false), days);
  assert.deepEqual(days.slice(7), calendarDates(shiftDay(days[12], 7), false).slice(0, 14));
  assert.deepEqual(days.slice(0, 14), calendarDates(shiftDay(days[12], -7), false).slice(7));
});

test('three-week views cross leap days, daylight saving and year boundaries without gaps', () => {
  for (const center of ['2024-02-29', '2026-03-08', '2026-11-01', '2026-12-31', '2027-01-01']) {
    const dates = calendarDates(center, false);
    assert.equal(new Set(dates).size, 21);
    dates.forEach((d, index) => {
      assert.equal(validDate(d), true);
      assert.equal(weekday(d), index % 7);
      if (index > 0) assert.equal(Date.parse(d) - Date.parse(dates[index-1]), 86400000);
    });
  }
});

test('month view includes every day exactly once and dates outside app limits are blank', () => {
  const lengths = { '0001-01': 31, '0096-02': 29, '1900-02': 28, '2024-02': 29, '2026-12': 31, '9999-12': 31 };
  for (const [month, length] of Object.entries(lengths)) {
    const first = month + '-01';
    const dates = calendarDates(first, true);
    assert.equal(dates.indexOf(first), weekday(first));
    assert.equal(dates.filter(Boolean).length, length);
    assert.ok(dates.filter(Boolean).every(validDate));
  }
  assert.equal(shiftDay('0001-01-01', -1), '');
  assert.equal(shiftDay('9999-12-31', 1), '');
  assert.equal(calendarDates('0001-01-01', false)[8], '0001-01-01');
  assert.ok(calendarDates('9999-12-31', false).every(d => !d || validDate(d)));
});

test('only clear horizontal gestures move the calendar', () => {
  assert.equal(swipeStep(80, 15), -1);
  assert.equal(swipeStep(-90, 4), 1);
  assert.equal(swipeStep(35, 2), 0);
  assert.equal(swipeStep(72, 70), 0);
  assert.equal(swipeStep(-12, -100), 0);
});
