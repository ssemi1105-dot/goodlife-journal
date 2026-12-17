import { monthLength } from './isoDate.js';

// Step through civil days in UTC so DST and the browser time zone cannot move
// a date into a different column. The calendar accepts only four-digit years.
const midnight = day => new Date(day + 'T00:00:00Z');
export const weekday = day => midnight(day).getUTCDay();

export function shiftDay(day, delta) {
  const date = midnight(day);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999 ? date.toISOString().slice(0, 10) : '';
}

export function calendarDates(center, monthly) {
  if (monthly) {
    const month = center.slice(0, 7);
    const offset = weekday(month + '-01');
    return Array.from({ length: offset + monthLength(month) }, (_, i) =>
      i < offset ? '' : month + '-' + String(i - offset + 1).padStart(2, '0'));
  }
  const offset = weekday(center) + 7;
  return Array.from({ length: 21 }, (_, i) => shiftDay(center, i - offset));
}

export function swipeStep(dx, dy) {
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.6) return 0;
  return dx < 0 ? 1 : -1;
}
