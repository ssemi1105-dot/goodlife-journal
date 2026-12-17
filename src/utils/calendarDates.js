import { CATEGORY_MAP } from '../data/categoryDefinitions.js';
import { monthLength, validDate } from './isoDate.js';
import {
  getInvestmentRecordType, getKpassRecordDate,
  isMovieRecord, recordDate,
} from './recordUtils.js';

const periods = {
  video: 'watchPeriod',
  fishing: 'fishingPeriod',
  domesticTravel: 'travelPeriod',
  overseasTravel: 'travelPeriod',
};

export { monthLength, validDate };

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
