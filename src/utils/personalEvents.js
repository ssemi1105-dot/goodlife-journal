import { isoDay, monthLength, validDate } from './calendarDates.js';

// A private schedule uses the same revision, backup and recovery path as a
// journal row. Keep it outside CATEGORIES so it never becomes a transaction.
export const EVENT_CATEGORY = '__calendar_event';
export const isPersonalEvent = row => row.category_id === EVENT_CATEGORY;

export function eventsInMonth(events, month) {
  const days = {};
  const last = monthLength(month);
  const firstDay = isoDay(month, 1);
  const lastDay = isoDay(month, last);
  for (const row of events) {
    if (!isPersonalEvent(row)) continue;
    const { date, endDate = date } = row.data || {};
    if (!validDate(date) || !validDate(endDate) || endDate < firstDay || date > lastDay) continue;
    const from = date < firstDay ? 1 : Number(date.slice(-2));
    const to = endDate > lastDay ? last : Number(endDate.slice(-2));
    for (let i = from; i <= to; i++) (days[isoDay(month, i)] ??= []).push(row);
  }
  for (const entries of Object.values(days)) {
    entries.sort((a, b) => (a.data.date + a.data.startTime).localeCompare(b.data.date + b.data.startTime));
  }
  return days;
}

export function cleanEvent(input) {
  const { date, endDate = date, startTime = '', endTime = '', memo = '', title } = input;
  if (typeof title !== 'string' || !title.trim() || title.length > 100) throw new Error('일정 제목을 100자 이내로 입력해주세요.');
  if (!validDate(date) || !validDate(endDate) || endDate < date) throw new Error('시작일과 종료일을 확인해주세요.');
  const time = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!(startTime === '' && endTime === '') && !(time(startTime) && time(endTime))) {
    throw new Error('시작 시간과 종료 시간을 확인해주세요.');
  }
  if (startTime && date === endDate && startTime >= endTime) throw new Error('종료 시간은 시작 시간보다 늦어야 해요.');
  if (typeof memo !== 'string' || memo.length > 2000) throw new Error('메모는 2,000자 이내로 입력해주세요.');
  return { title: title.trim(), date, endDate, startTime, endTime, memo: memo.trim() };
}
