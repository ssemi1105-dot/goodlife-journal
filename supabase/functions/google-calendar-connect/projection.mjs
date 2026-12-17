// This runs in the Edge Function. Only these explicit fields may leave the
// journal. A generated records.title can contain weight, pay or a private note.
const categories = {
  video: ['영상시청', 'title'],
  fishing: ['낚시', 'location'],
  dining: ['외식', 'restaurant'],
  cooking: ['요리', 'dish'],
  exercise: ['체중관리'],
  shopping: ['쇼핑'],
  meeting: ['모임', 'meetingName'],
  game: ['게임', 'game'],
  dream: ['꿈 기록'],
  idea: ['아이디어'],
  recipe: ['레시피', 'dish'],
  investment: ['투자'],
  hospital: ['병원진료'],
  salary: ['월급'],
  delivery: ['배달음식', 'restaurant'],
  savings: ['적금'],
  subscription: ['구독관리'],
  kpass: ['K-pass'],
  annual_leave: ['연차관리'],
  workMeal: ['회사식사', 'restaurant'],
  outing: ['나들이', 'destination'],
  domesticTravel: ['국내여행', 'region'],
  overseasTravel: ['해외여행', 'country'],
  vehicle: ['차량관리'],
  culture: ['문화생활', 'eventTitle'],
  workout: ['운동기록', 'activityName'],
};
const periods = {
  video: 'watchPeriod', fishing: 'fishingPeriod', domesticTravel: 'travelPeriod', overseasTravel: 'travelPeriod',
};
const dayFormat = /^\d{4}-\d{2}-\d{2}$/;
const timeFormat = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const privateDetail = /[\p{Cc}\p{Sc}]|:\/\/|@|\d{5}|\d,\d{3}|(?:KRW|USD|JPY|EUR)\s*\d|\d[\d., ]*(?:만|천|백)?\s*(?:원|달러|엔|KRW|USD|JPY|EUR)/iu;

function validDay(day) {
  if (typeof day !== 'string' || !dayFormat.test(day) || day.startsWith('0000')) return false;
  const date = new Date(day + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day);
}

// Google all-day ends are exclusive. Step by civil date without applying
// the host's local time zone or a DST adjustment.
function shiftDay(day, delta) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return null;
  return date.toISOString().slice(0, 10);
}

function journalTitle(row, data) {
  const [label, field] = categories[row.category_id];
  if (!field) return label;
  let name = data[field];
  if (row.category_id === 'video' && typeof name === 'object') name = name?.title || name?.tmdbTitle;
  if (row.category_id === 'meeting' && (typeof name !== 'string' || !name.trim())) name = row.title;
  if (typeof name !== 'string') return label;
  name = name.trim();
  // Fall back to the category for free-form notes, links and money amounts
  // accidentally entered into the name field.
  if (!name || name === label || name.length > 60 || privateDetail.test(name)) return label;
  return label + ' · ' + name;
}

// Mirror the app's recordDateRange for the subset of records with a real
// calendar day. Parity tests compare both paths, including legacy data.
function journalDates({ category_id: id, occurred_on: occurred }, data) {
  let date = occurred || data.date;
  let end;
  if (id === 'annual_leave') {
    if (data.recordType === 'grant') return null;
    date = data.date || date;
  } else if (id === 'kpass') {
    // The first day used to be a placeholder for a month-only charge.
    date = typeof data.date === 'string' && dayFormat.test(data.date) ? data.date
      : typeof occurred === 'string' && !occurred.endsWith('-01') ? occurred : null;
  } else if (id === 'meeting') {
    date = validDay(data.date) ? data.date : occurred;
  } else if (id === 'investment' && data.sellDate && !['holding', 'buy', 'watch'].includes(data.recordType)) {
    date = data.sellDate;
  } else if (periods[id]) {
    const movie = data.mediaType ? ['영화', 'movie'].includes(data.mediaType)
      : (data.title?.mediaType || data.title?.tmdbMediaType || data.tmdbMediaType) === 'movie';
    if (id === 'video' && movie) {
      date = data.date || occurred || data.startDate || data.endDate;
    } else {
      const range = data[periods[id]];
      date = data.startDate || (range?.end && range.start) || date || range?.start;
      end = data.endDate || range?.end;
    }
  }
  if (!validDay(date)) return null;
  return { date, endDate: validDay(end) && end > date ? end : date };
}

function allDay(summary, date, endDate) {
  const exclusiveEnd = shiftDay(endDate, 1);
  return exclusiveEnd ? { summary, start: { date }, end: { date: exclusiveEnd } } : null;
}

const timed = (date, time) => ({ dateTime: date + 'T' + time + ':00+09:00', timeZone: 'Asia/Seoul' });

export function projectRecord(row) {
  const id = row?.category_id;
  if (typeof id !== 'string') return null;
  const data = row.data || {};
  if (id === '__tft_day') {
    const { games, top4, wins } = data;
    if (!validDay(row.occurred_on) || ![games, top4, wins].every(Number.isSafeInteger)
      || games < 1 || top4 > games || wins > top4 || wins < 0) return null;
    return allDay(`롤체 · ${games}판 · 순방 ${top4}회 · 1위 ${wins}회`, row.occurred_on, row.occurred_on);
  }
  if (id !== '__calendar_event') {
    if (!Object.hasOwn(categories, id)) return null;
    const dates = journalDates(row, data);
    return dates && allDay(journalTitle(row, data), dates.date, dates.endDate);
  }
  const { title, date, endDate = date, startTime = '', endTime = '' } = data;
  if (typeof title !== 'string' || !title.trim() || title.length > 100 ||
      !validDay(date) || !validDay(endDate) || date > endDate) return null;
  const summary = title.trim();
  if (startTime === '' && endTime === '') return allDay(summary, date, endDate);
  if (typeof startTime !== 'string' || typeof endTime !== 'string' ||
      !timeFormat.test(startTime) || !timeFormat.test(endTime) ||
      (date === endDate && startTime >= endTime)) return null;
  return { summary, start: timed(date, startTime), end: timed(endDate, endTime) };
}

function seoulMinute(point) {
  if (typeof point?.dateTime !== 'string') return null;
  // Require exact minute precision to avoid silently rounding a Google event
  // when editing it later in the Goodlife HH:mm form.
  const match = /^(\d{4}-\d{2}-\d{2})T(\d\d:\d\d)(?::00(?:\.0+)?)?(Z|[+-]\d\d:\d\d)?$/.exec(point.dateTime);
  if (!match || !validDay(match[1]) || !timeFormat.test(match[2])) return null;
  const offset = match[3] || (point.timeZone === 'Asia/Seoul' ? '+09:00' : point.timeZone === 'UTC' ? 'Z' : '');
  if (!offset) return null;
  const instant = Date.parse(match[1] + 'T' + match[2] + ':00' + offset);
  if (!Number.isFinite(instant)) return null;
  const local = new Date(instant + 9 * 3600000).toISOString();
  return validDay(local.slice(0, 10)) ? local.slice(0, 16) : null;
}

// Null means unsupported; cancellation is handled explicitly by the caller.
// Never copy attendee information, Google descriptions, locations or links.
export function eventData(event) {
  if (!event || (event.status && !['confirmed', 'tentative'].includes(event.status)) ||
      (event.eventType && event.eventType !== 'default') || event.recurringEventId || event.recurrence?.length ||
      event.locked || event.attendees?.length || event.attendeesOmitted || event.organizer?.self === false ||
      event.endTimeUnspecified || (event.summary != null && typeof event.summary !== 'string')) return null;
  const title = event.summary?.trim() || '(제목 없음)';
  if (title.length > 100 || title.includes('\0')) return null;
  const { start, end } = event;
  if (start?.date != null || end?.date != null) {
    if (start?.dateTime != null || end?.dateTime != null || !validDay(start?.date) ||
        !validDay(end?.date) || start.date >= end.date) return null;
    return { title, date: start.date, endDate: shiftDay(end.date, -1), startTime: '', endTime: '' };
  }
  const from = seoulMinute(start), to = seoulMinute(end);
  if (!from || !to || from >= to) return null;
  return { title, date: from.slice(0, 10), endDate: to.slice(0, 10), startTime: from.slice(11), endTime: to.slice(11) };
}
