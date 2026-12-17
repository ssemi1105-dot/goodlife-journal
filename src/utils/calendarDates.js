import { CATEGORY_MAP } from '../data/categoryDefinitions';
import {
  getInvestmentRecordType, getKpassRecordDate,
  isMovieRecord, recordDate,
} from './recordUtils';

const periods = {
  video: 'watchPeriod',
  fishing: 'fishingPeriod',
  domesticTravel: 'travelPeriod',
  overseasTravel: 'travelPeriod',
};

// Compare local calendar dates as ISO strings. Never shift them through UTC.
export function monthLength(month) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month.startsWith('0000')) return 0;
  const year = Number(month.slice(0, 4));
  const m = Number(month.slice(5));
  if (m !== 2) return [4, 6, 9, 11].includes(m) ? 30 : 31;
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = Number(value.slice(-2));
  return day > 0 && day <= monthLength(value.slice(0, 7));
}

export const isoDay = (month, day) => month + '-' + String(day).padStart(2, '0');

export function monthlyDate(month, configuredDay) {
  if (typeof configuredDay !== 'number' && typeof configuredDay !== 'string') return '';
  const day = Number(configuredDay);
  const last = monthLength(month);
  if (!last || !Number.isInteger(day) || day < 1 || day > 31) return '';
  return isoDay(month, Math.min(day, last));
}

export function isReminderDay(configuredDay, today) {
  return validDate(today) && monthlyDate(today.slice(0, 7), configuredDay) === today;
}

export function recordDateSeed(categoryId, date) {
  if (!validDate(date)) return null;
  if (categoryId === 'annual_leave') return { date, year: date.slice(0, 4), recordType: 'use' };
  if (categoryId === 'kpass') return { date, yearMonth: date.slice(0, 7) };
  if (categoryId === 'subscription') return { date, billingDay: String(Number(date.slice(-2))), active: true };
  if (categoryId === 'salary') return { date, salaryBasis: '세후' };
  // The form derives its editable range from date until a period is chosen.
  return { date };
}

// The yearly leave grant and older month-only K-pass rows have synthetic
// occurred_on values. They belong to a year/month, never to a particular day.
export function recordDateRange(record) {
  const id = record?.category_id;
  if (!Object.hasOwn(CATEGORY_MAP, id)) return null;
  const data = record.data || {};
  let start = recordDate(record);
  let end;
  if (id === 'annual_leave') {
    if (data.recordType === 'grant') return null;
    start = data.date || start;
  } else if (id === 'kpass') {
    start = getKpassRecordDate(record);
  } else if (id === 'investment' && getInvestmentRecordType(data) === 'sell') {
    start = data.sellDate || start;
  } else if (periods[id] && !(id === 'video' && isMovieRecord(data))) {
    const range = data[periods[id]];
    // A blank-ended form sometimes carries an old default start inside the
    // field itself. Prefer the saved occurrence unless a range was entered.
    start = data.startDate || (range?.end && range.start) || start || range?.start;
    end = data.endDate || range?.end;
  }
  if (!validDate(start)) return null;
  return { start, end: validDate(end) && end > start ? end : start };
}
