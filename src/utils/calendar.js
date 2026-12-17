import { CATEGORY_MAP } from '../data/categoryDefinitions';
import { formatMoney, getKpassMonth, getMeetingName, getRecordFinanceValue, todayIso } from './recordUtils';
import { isoDay, monthLength, monthlyDate, recordDateRange, validDate } from './calendarDates';

const promptTitles = { salary: '월급날', savings: '적금 납입일', subscription: '구독료 확인일' };

function undatedInMonth(record, month) {
  if (record.category_id === 'kpass') return getKpassMonth(record) === month;
  if (record.category_id === 'annual_leave' && record.data?.recordType === 'grant') {
    return String(record.data.year || record.occurred_on?.slice(0, 4)) === month.slice(0, 4);
  }
  return false;
}

// Monthly subscription records can change price, billing day, or active status.
// Keep every real charge in the journal, but project only the latest settings.
function keepLatestSubscription(services, record, start) {
  const name = String(record.data?.service || record.title || record.id).trim().toLowerCase();
  const previous = services.get(name);
  if (!previous || start > previous.start || (start === previous.start
    && (record.updated_at || record.created_at || '') > (previous.record.updated_at || previous.record.created_at || ''))) {
    services.set(name, { record, start });
  }
}

export function buildCalendarMonth(records, settings, month, today = todayIso()) {
  const days = {};
  const undated = [];
  const last = monthLength(month);
  if (!last) return { days, undated };
  const firstDate = isoDay(month, 1);
  const lastDate = isoDay(month, last);
  const services = new Map();
  const dayOf = date => days[date] ??= { records: [], reminders: [], expense: 0, income: 0 };
  const upcoming = date => date >= firstDate && date <= lastDate && date >= today && validDate(date);

  for (const record of records) {
    const span = recordDateRange(record);
    if (!span) {
      if (record && undatedInMonth(record, month)) undated.push(record);
      continue;
    }
    const { start, end } = span;
    if (start > lastDate) continue;
    const categoryId = record.category_id;
    const data = record.data || {};
    if (categoryId === 'subscription') keepLatestSubscription(services, record, start);
    if (categoryId === 'savings' || categoryId === 'vehicle') {
      const savings = categoryId === 'savings';
      const date = savings ? data.maturityDate : data.nextServiceDate;
      if (upcoming(date) && date >= start) {
        const name = (savings ? data.name : data.vehicleName) || record.title || CATEGORY_MAP[categoryId].label;
        const title = name + (savings ? ' 만기' : ' 점검');
        const list = dayOf(date).reminders;
        if (!list.some(item => item.title === title)) {
          list.push({ id: categoryId + ':' + record.id, title, description: savings ? '적금 만기일' : '다음 점검일', record, categoryId });
        }
      }
    }
    if (end < firstDate) continue;

    // Intersect before iterating. Even long trips take at most 31 iterations.
    const from = start < firstDate ? 1 : Number(start.slice(-2));
    const through = end > lastDate ? last : Number(end.slice(-2));
    for (let day = from; day <= through; day += 1) dayOf(isoDay(month, day)).records.push(record);
    if (start >= firstDate) {
      const value = getRecordFinanceValue(record, settings?.finance_modes);
      dayOf(start).expense += value.expense;
      dayOf(start).income += value.income;
    }
  }

  for (const { record, start } of services.values()) {
    const data = record.data || {};
    if (data.active !== true && data.active !== 'true') continue;
    const date = monthlyDate(month, data.billingDay);
    if (!upcoming(date) || date <= start) continue;
    const amount = data.monthlyCost || record.amount;
    dayOf(date).reminders.push({
      id: 'subscription:' + record.id,
      title: (data.service || record.title || '구독료') + ' 결제',
      description: amount ? formatMoney(amount) + ' 예정' : '결제 예정',
      record, categoryId: 'subscription',
    });
  }

  const config = settings?.reminder_settings || {};
  for (const [categoryId, title] of Object.entries(promptTitles)) {
    const option = config[categoryId];
    if (!option?.enabled) continue;
    const date = monthlyDate(month, option.day);
    if (!upcoming(date) || config.dismissed?.[categoryId + '-' + date]) continue;
    const day = dayOf(date);
    if (day.records.some(row => row.category_id === categoryId) || day.reminders.some(row => row.categoryId === categoryId)) continue;
    day.reminders.push({ id: 'monthly:' + categoryId, title, description: '매월 알림', categoryId });
  }
  return { days, undated };
}

// Include ongoing events once at the start of the window. Use UTC strictly
// for stepping civil dates so daylight saving cannot skip a local day.
export function upcomingItems(records, events, settings, today) {
  const cursor = new Date(today + 'T00:00:00Z');
  const rows = [];
  const months = new Set();
  let last;
  for (let i = 0; i < 30; i++) {
    last = cursor.toISOString().slice(0, 10);
    months.add(last.slice(0, 7));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  for (const row of events) {
    const { date, endDate = date, title, startTime } = row.data;
    if (date > last || endDate < today || !validDate(date)) continue;
    rows.push({ id: row.id, title, date: date < today ? today : date,
      description: date < today ? '진행 중' : startTime || '하루 종일', order: startTime || '' });
  }
  for (const month of months) {
    const { days } = buildCalendarMonth(records, settings, month, today);
    for (const [date, day] of Object.entries(days)) {
      if (date < today || date > last) continue;
      for (const record of day.records) {
        if (record.category_id !== 'meeting') continue;
        const title = getMeetingName(record) || '모임';
        rows.push({ id: record.id, date, title, description: '모임', order: '', meeting: true });
      }
      for (const item of day.reminders) rows.push({ ...item, date, order: '', automatic: true });
    }
  }
  return rows.sort((a, b) => (a.date + a.order).localeCompare(b.date + b.order));
}
