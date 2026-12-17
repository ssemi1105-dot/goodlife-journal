import { presentRecord, getRecordPeriod, displayText } from '../utils/recordPresentation';
import { getMenuPreview, isMovieRecord, toNumber } from '../utils/recordUtils';
import { recordDateRange } from '../utils/calendarDates';
import { CATEGORY_MAP } from '../data/categoryDefinitions';
import RecordImagePreview, { hasRecordImage } from './ui/RecordImagePreview';
import RatingPreview from './ui/RatingPreview';
import CategoryIcon from './ui/CategoryIcon';

function videoProgress(data) {
  if (!isMovieRecord(data)) {
    const first = toNumber(data.episodeStart);
    const last = toNumber(data.episodeEnd);
    if (first && last && first !== last) return `${first}~${last}화`;
    if (first || last) return `${first || last}화`;
  }
  return displayText(data.watchStatus);
}

function previewDetail(record, info, day, menu, span) {
  if (!day) return record.category_id === 'annual_leave' && record.data?.recordType === 'grant' ? '' : getRecordPeriod(record);
  if (span && span.start !== span.end) {
    const from = span.start.slice(5).replace('-', '.');
    const to = span.end.slice(5).replace('-', '.');
    return `${from} ~ ${to}`;
  }
  if (record.category_id === 'workMeal' && menu) return info.title;
  return menu || info.details[0] || displayText(info.note);
}

function previewStatus(id, data, day, span) {
  if (id === 'video') return videoProgress(data);
  if (id === 'workMeal') return displayText(data.companyMealPaymentType);
  // Multi-day costs are booked once on the start day in the calendar.
  if (span && span.start < day && day <= span.end) {
    const elapsed = (Date.parse(day) - Date.parse(span.start)) / 86400000;
    return `${elapsed + 1}일 차`;
  }
  return '';
}

// Keep the day list and the home preview consistent. The full record and its
// accounting value stay available in the detail view.
export default function RecentRecordContent({ record, actions, day }) {
  const info = presentRecord(record);
  const { category_id: id } = record;
  const data = record.data || {};
  const menu = ['workMeal', 'dining', 'delivery'].includes(id) ? getMenuPreview(data).label : '';
  const title = (id === 'workMeal' && menu) || info.title;
  const category = CATEGORY_MAP[id]?.label || '기록';
  const span = day && recordDateRange(record);
  const status = previewStatus(id, data, day, span);
  const subtitle = previewDetail(record, info, day, menu, span);
  const secondary = [category, subtitle].filter(Boolean).join(' · ');
  const amount = info.primary?.value;
  const value = status || (amount === '0원' ? '' : amount);
  return <div className="journal-recent-row">
    {hasRecordImage(record) ? <RecordImagePreview record={record} /> : <CategoryIcon categoryId={id} />}
    <div className="journal-recent-copy">
      <strong title={title}>{title}</strong>
      <small title={secondary}>{secondary}</small>
    </div>
    <div className="journal-recent-end">
      {value ? <strong className={status ? 'home-activity' : info.primary.tone}>{value}</strong> : <RatingPreview value={record.rating ?? data.rating} />}
      {actions}
    </div>
  </div>;
}
