import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupTftDays } from '../src/utils/tftDays.js';

const match = (match_id, played_at, placement, queue_id = 1100) => ({ match_id, played_at, placement, queue_id });

test('TFT uses Korean midnight, orders games by timestamp, and counts first as a top-four finish', () => {
  const rows = [
    match('A', '2026-12-31T15:00:00Z', 4),
    match('B', '2026-12-31T14:59:59Z', 8),
    match('C', '2026-12-31T16:00:00Z', 1, 1090),
    match('D', '2027-01-01T00:30:00+09:00', 5),
  ];
  const original = structuredClone(rows);
  assert.deepEqual(groupTftDays(rows), [
    { date: '2027-01-01', games: 3, top4: 2, wins: 1, matches: [rows[2], rows[3], rows[0]] },
    { date: '2026-12-31', games: 1, top4: 0, wins: 0, matches: [rows[1]] },
  ]);
  assert.deepEqual(rows, original);
});

test('overlapping pages, other queues and invalid placements do not inflate TFT totals', () => {
  const time = '2026-01-15T01:30:00Z';
  const valid = match('A', time, 2);
  assert.deepEqual(groupTftDays([
    valid, { ...valid }, match('B', time, 1, 1160), match('C', time, 0),
    match('D', time, 9), match('E', 'invalid', 1), match('F', time, 1.5),
  ]), [{ date: '2026-01-15', games: 1, top4: 1, wins: 0, matches: [valid] }]);
  assert.deepEqual(groupTftDays([]), []);
});
