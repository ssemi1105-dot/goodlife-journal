import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, CalendarRange, ChevronLeft, ChevronRight, Clock3, Image, Plus, RefreshCw, Repeat2, Trash2, Trophy, UsersRound, X } from 'lucide-react';
import { buildCalendarMonth } from '../utils/calendar';
import { isoDay, monthLength, monthlyDate, recordDateRange } from '../utils/calendarDates';
import { isOwnedPhotoPath, useRecordPhoto } from '../hooks/useRecordPhoto';
import { photoPaths } from '../services/recordStorage';
import { cleanEvent, eventsInMonth } from '../utils/personalEvents';
import { formatMoney } from '../utils/recordUtils';
import RecordCard from './RecordCard';
import ProgressiveRows from './ui/ProgressiveRows';
import './calendar.css';

const WEEK = Array.from('일월화수목금토');
const emptyDay = { records: [], reminders: [], expense: 0, income: 0 };
const shortDay = date => Number(date.slice(5, 7)) + '월 ' + Number(date.slice(8)) + '일';
const weekday = date => new Date(date + 'T12:00:00').getDay();

function eventTime({ date, endDate, startTime, endTime }) {
  const time = startTime ? startTime + ' ~ ' + endTime : '하루 종일';
  if (!endDate || date === endDate) return time;
  return [shortDay(date), startTime, '~', shortDay(endDate), endTime].filter(Boolean).join(' ');
}

function EventDialog({ event, date, onSave, onClose }) {
  const dialog = useRef(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [allDay, setAllDay] = useState(!event?.data.startTime);
  const [form, setForm] = useState(() => ({
    title: event?.data.title || '', date: event?.data.date || date, endDate: event?.data.endDate || date,
    startTime: event?.data.startTime || '09:00', endTime: event?.data.endTime || '10:00', memo: event?.data.memo || '',
  }));

  useLayoutEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  function field(key) {
    return { value: form[key], onChange: e => {
      const value = e.target.value;
      const patch = { [key]: value };
      if (key === 'date' && (form.date === form.endDate || value > form.endDate)) patch.endDate = value;
      setForm({ ...form, ...patch });
      setError('');
    } };
  }

  async function submit(removing) {
    if (pending.current) return;
    if (removing && !window.confirm('이 일정을 휴지통으로 옮길까요? 설정에서 복구할 수 있어요.')) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave(removing ? null : cleanEvent(allDay ? { ...form, startTime: '', endTime: '' } : form));
    } catch (err) {
      setError(err.message || '변경하지 못했어요. 다시 시도해주세요.');
      setBusy(false);
      pending.current = false;
    }
  }

  return <dialog className="calendar-dialog" ref={dialog} aria-labelledby="event-heading"
    onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={e => { e.preventDefault(); submit(false); }}>
      <header>
        <h2 id="event-heading">{event ? '개인 일정 수정' : '개인 일정 추가'}</h2>
        <button type="button" aria-label="닫기" onClick={onClose} disabled={busy}><X size={22} /></button>
      </header>
      <fieldset disabled={busy}>
        <label>일정 제목<input type="text" autoComplete="off" required maxLength={100} placeholder="어떤 일정인가요?" {...field('title')} /></label>
        <label className="calendar-allday">하루 종일<input type="checkbox" role="switch" checked={allDay} onChange={e => setAllDay(e.target.checked)} /></label>
        <div>
          <label>시작일<input type="date" required min="0001-01-01" max="9999-12-31" {...field('date')} /></label>
          <label>종료일<input type="date" required min={form.date} max="9999-12-31" {...field('endDate')} /></label>
        </div>
        {!allDay && <div>
          <label>시작 시간<input type="time" required {...field('startTime')} /></label>
          <label>종료 시간<input type="time" required {...field('endTime')} /></label>
        </div>}
        <label>메모<textarea rows={2} maxLength={2000} placeholder="장소나 준비할 것" {...field('memo')} /></label>
      </fieldset>
      {error && <p role="alert" className="form-error">{error}</p>}
      <footer>
        {event && <button type="button" aria-label="일정 삭제" disabled={busy} onClick={() => submit(true)}><Trash2 size={21} /></button>}
        <button className="primary-button" type="submit" disabled={busy}>{busy ? '처리 중…' : '일정 저장'}</button>
      </footer>
    </form>
  </dialog>;
}

// Only use uploads. A poster from a film search is not a personal photo.
function dayPhoto(records, date) {
  let ongoing;
  for (const record of records) {
    const path = photoPaths(record).find(path => isOwnedPhotoPath(record.user_id, path));
    if (!path) continue;
    const photo = { path, revision: record.updated_at };
    if (recordDateRange(record)?.start === date) return photo;
    ongoing ??= photo;
  }
  return ongoing;
}

function CalendarPhoto({ photo }) {
  const { ref, url } = useRecordPhoto(photo.path, photo.revision);
  const [failed, setFailed] = useState(null);
  return <span ref={ref} className="calendar-photo" aria-hidden="true">
    {url && failed !== url && <img src={url} alt="" loading="lazy" decoding="async" fetchPriority="low"
      onError={() => setFailed(url)} />}
  </span>;
}

function MonthGrid({ month, date, today, days, plans, photos, onSelect, ready, tftDays }) {
  const offset = weekday(isoDay(month, 1));
  const cells = Array.from({ length: monthLength(month) }, (_, i) => {
    const key = isoDay(month, i + 1);
    const records = days[key]?.records || [];
    const entries = records.length;
    const meeting = records.some(record => record.category_id === 'meeting');
    const photo = photos?.[key];
    const count = (plans[key]?.length || 0) + (days[key]?.reminders.length || 0);
    const label = shortDay(key) + ' ' + WEEK[(offset + i) % 7] + '요일';
    return <button type="button" key={key} data-day={key} aria-pressed={key === date} aria-current={key === today ? 'date' : undefined}
      aria-label={ready ? label + ', 기록 ' + entries + '건, 일정 ' + count + '건' + (meeting ? ', 모임 있음' : '') + (photo ? ', 사진 있음' : '') + (tftDays[key] ? ', 롤체 ' + tftDays[key].games + '판' : '') : label}
      onClick={() => onSelect(key)}>
      <span>{i + 1}</span>
      <span className="calendar-markers" aria-hidden="true">
        {tftDays[key] && <Trophy className="calendar-tft" size={12} strokeWidth={2.6} />}
        {entries > 3 ? <b>{entries > 99 ? '99+' : entries}</b> : Array.from({ length: entries }, (_, n) => <i key={n} />)}
        {meeting && <UsersRound className="calendar-meeting" size={13} strokeWidth={2.6} />}
        {count > 0 && <i className="calendar-mint" />}
      </span>
      {photo && <CalendarPhoto key={photo.path} photo={photo} />}
    </button>;
  });
  return <section className="calendar-month" aria-label="월간 달력" aria-busy={!ready}>
    <div className="calendar-grid">
      {WEEK.map(day => <span key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, i) => <span key={i} aria-hidden="true" />)}
      {cells}
    </div>
    <footer>
      <span><i />생활 기록</span><span><UsersRound className="calendar-meeting" size={15} aria-hidden="true" />모임</span>
      <span><i className="calendar-mint" />일정·알림</span>
      {Object.keys(tftDays).some(day => day.startsWith(month)) && <span><Trophy className="calendar-tft" size={14} aria-hidden="true" />롤체</span>}
    </footer>
  </section>;
}

function SyncStrip({ sync, onSettings }) {
  if (!sync?.enabled) return null;
  const { syncing, conflicts, error, lastSyncedAt } = sync;
  const text = syncing ? '동기화 중…' : conflicts.length ? '변경 확인 ' + conflicts.length + '건'
    : error ? '동기화 확인 필요' : lastSyncedAt
      ? new Date(lastSyncedAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '동기화 대기 중';
  return <div className="calendar-sync-strip" data-warning={Boolean(error || conflicts.length)}>
    <button type="button" onClick={onSettings} aria-label={'Google 동기화 설정 열기 · ' + text}>
      <span>Google</span><span>{text}</span><ChevronRight size={14} aria-hidden="true" />
    </button>
    <button type="button" disabled={syncing} onClick={sync.syncNow} aria-label="Google 캘린더 지금 동기화">
      <RefreshCw size={14} aria-hidden="true" />동기화
    </button>
  </div>;
}

export default function CalendarScreen({ date, today, onSelect, records, events, settings, ready, calendarSync, onSyncSettings,
  onOpen, onEdit, onDelete, onAdd, onRegister, editor, onEvent, onSaveEvent, onClose, tftDays = {}, onOpenTft }) {
  const month = date.slice(0, 7);
  const year = Number(month.slice(0, 4));
  const monthNo = Number(month.slice(5));
  const dayNo = Number(date.slice(-2));
  const { days, undated } = useMemo(() => buildCalendarMonth(records, settings, month, today), [records, settings, month, today]);
  const [showPhotos, setShowPhotos] = useState(true);
  const photos = useMemo(() => {
    const result = {};
    for (const [key, day] of Object.entries(days)) {
      const photo = dayPhoto(day.records, key);
      if (photo) result[key] = photo;
    }
    return result;
  }, [days]);
  const plans = useMemo(() => eventsInMonth(events, month), [events, month]);
  const { records: rows, reminders, expense, income } = days[date] || emptyDay;
  const scheduled = plans[date] || [];
  const tftDay = tftDays[date];
  const empty = !rows.length && !scheduled.length && !reminders.length && !tftDay;
  const [showJump, setShowJump] = useState(false);

  function changeMonth(value) {
    const next = monthlyDate(value, dayNo);
    if (next) { onSelect(next); setShowJump(false); }
  }
  function move(delta) {
    const first = new Date(month + '-01T00:00:00Z');
    first.setUTCMonth(first.getUTCMonth() + delta);
    changeMonth(first.toISOString().slice(0, 7));
  }
  function card(record) {
    return <RecordCard key={record.id} record={record} homePreview day={date} onOpen={onOpen} onEdit={onEdit} onDelete={onDelete} />;
  }
  return <main className="screen calendar-screen">
    <header className="calendar-header">
      <button type="button" aria-label="이전 달" disabled={month === '0001-01'} onClick={() => move(-1)}><ChevronLeft size={22} /></button>
      <h1><button type="button" aria-expanded={showJump} onClick={() => setShowJump(!showJump)}>{year}년 {monthNo}월</button></h1>
      <button type="button" aria-label="다음 달" disabled={month === '9999-12'} onClick={() => move(1)}><ChevronRight size={22} /></button>
      {Object.keys(photos).length > 0 && <button type="button" className="calendar-photo-toggle"
        aria-label="달력에 사진 표시" aria-pressed={showPhotos} onClick={() => setShowPhotos(value => !value)}>
        <Image size={20} aria-hidden="true" />
      </button>}
      <button type="button" onClick={() => { onSelect(null); setShowJump(false); }}>오늘</button>
    </header>
    {showJump && <label className="calendar-jump">이동할 연월
      <input type="month" value={month} min="0001-01" max="9999-12" onChange={e => changeMonth(e.target.value)} />
    </label>}
    <MonthGrid {...{ month, date, today, days, plans, onSelect, ready, tftDays }} photos={showPhotos ? photos : null} />
    <SyncStrip sync={calendarSync} onSettings={onSyncSettings} />
    <section className="calendar-agenda" aria-labelledby="calendar-day">
      <header aria-live="polite">
        <h2 id="calendar-day">{dayNo}일 {WEEK[weekday(date)]}요일{ready && rows.length > 0 && <small>기록 {rows.length}건</small>}</h2>
        {ready && (expense !== 0 || income !== 0) && <div>
          {expense !== 0 && <span>지출 <strong>{formatMoney(expense)}</strong></span>}
          {income !== 0 && <span>수입 <strong className="income-text">{formatMoney(income)}</strong></span>}
        </div>}
      </header>
      {!ready && <p className="empty-text" role="status">전체 기록과 설정을 확인하고 있어요.</p>}
      {tftDay && <button type="button" className="calendar-event calendar-tft-day" onClick={onOpenTft}>
        <Trophy size={18} aria-hidden="true" /><strong>롤체 {tftDay.games}판</strong>
        <small>순방 {tftDay.top4}회 · 1위 {tftDay.wins}회</small>
      </button>}
      {scheduled.map(row => <button type="button" className="calendar-event" key={row.id} onClick={() => onEvent(row)}>
        <Clock3 size={18} /><strong>{row.data.title}</strong><small>{eventTime(row.data)}</small>
      </button>)}
      {ready && reminders.map(item => <button type="button" className="calendar-event is-reminder" key={item.id}
        onClick={e => item.record ? onOpen(item.record, e.currentTarget) : onRegister(item.categoryId)}>
        <Repeat2 size={18} /><strong>{item.title}</strong><small>{item.description}</small>
      </button>)}
      {ready && empty && <div className="calendar-empty"><CalendarRange size={28} /><span>아직 일정과 기록이 없어요</span></div>}
      <div className="record-list"><ProgressiveRows key={date} rows={rows}>{card}</ProgressiveRows></div>
      <footer>
        <button type="button" onClick={() => onEvent()}><CalendarPlus size={18} />일정 추가</button>
        <button type="button" onClick={e => onAdd(e.currentTarget)}><Plus size={18} />기록 추가</button>
      </footer>
    </section>
    {undated.length > 0 && <details className="calendar-undated" key={month}>
      <summary>월·연 단위 기록 {ready ? undated.length + '건' : '집계 중'}</summary>
      <ProgressiveRows rows={undated}>{card}</ProgressiveRows>
    </details>}
    {editor && <EventDialog key={editor.draftId} event={editor.event} date={date} onSave={onSaveEvent} onClose={onClose} />}
  </main>;
}
