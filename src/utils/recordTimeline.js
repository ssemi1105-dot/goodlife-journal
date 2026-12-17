import { CATEGORY_MAP } from '../data/categoryDefinitions.js';
import { monthLength, recordDateRange, validDate } from './calendarDates.js';
import { formatKpassMonth, getKpassMonth } from './recordUtils.js';

// Match calendar dates, but list a trip or viewing period only on its first day.
// Partial dates sort just after known days in the same month or year.
function timelinePeriod(record) {
  const span = recordDateRange(record);
  if (span) return span.start;
  if (record.category_id === 'kpass') {
    const month = getKpassMonth(record);
    if (monthLength(month)) return month;
  }
  if (record.category_id === 'annual_leave' && record.data?.recordType === 'grant') {
    const year = String(record.data.year || '').trim();
    if (/^[1-9]\d{3}$/.test(year)) return year;
    if (validDate(record.occurred_on)) return record.occurred_on.slice(0, 4);
  }
  return '';
}

export function buildRecordTimeline(records = []) {
  const rows = [];
  for (const record of records) {
    if (!Object.hasOwn(CATEGORY_MAP, record?.category_id)) continue;
    const timestamp = Date.parse(record.created_at);
    rows.push({ record, period: timelinePeriod(record), created: Number.isFinite(timestamp) ? timestamp : -Infinity });
  }
  rows.sort((a, b) => b.period.localeCompare(a.period) || b.created - a.created ||
    String(b.record.id).localeCompare(String(a.record.id)));
  const byCategory = new Map();
  for (const row of rows) {
    const id = row.record.category_id;
    if (!byCategory.has(id)) byCategory.set(id, []);
    byCategory.get(id).push(row);
  }
  return { rows, byCategory };
}

export function timelineDateLabel(period, today) {
  if (!period) return '날짜 미기록';
  if (period.length === 4) return period + '년 · 연간 기록';
  if (period.length === 7) return formatKpassMonth(period) + ' · 일자 미기록';
  const [year, month, day] = period.split('-');
  const weekday = '일월화수목금토'[new Date(period + 'T00:00Z').getUTCDay()];
  const prefix = period === today ? '오늘 · ' : year === today?.slice(0, 4) ? '' : year + '년 ';
  return prefix + Number(month) + '월 ' + Number(day) + '일 (' + weekday + ')';
}
