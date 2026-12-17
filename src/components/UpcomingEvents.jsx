import { useLayoutEffect, useMemo, useRef } from 'react';
import { CalendarDays, Clock3, Repeat2, UsersRound, X } from 'lucide-react';
import { upcomingItems } from '../utils/calendar';
import ProgressiveRows from './ui/ProgressiveRows';
import './calendar.css';

export default function UpcomingEvents({ records, events, settings, today, ready, onSelect, onClose }) {
  const ref = useRef(null);
  const rows = useMemo(() => ready ? upcomingItems(records, events, settings, today) : [],
    [records, events, settings, today, ready]);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="calendar-dialog upcoming-dialog" onCancel={onClose} aria-labelledby="upcoming-heading">
    <header>
      <h2 id="upcoming-heading">다가오는 일정</h2>
      <button type="button" aria-label="닫기" onClick={onClose}><X size={22} /></button>
    </header>
    <p>{ready ? '오늘부터 30일간의 개인 일정, 모임과 알림' : '일정과 알림을 확인하고 있어요.'}</p>
    {ready && !rows.length && <div className="calendar-empty"><CalendarDays size={30} />예정된 일정이 없어요</div>}
    <ProgressiveRows rows={rows}>{item => <button className="upcoming-item" type="button" key={item.date + item.id}
      onClick={() => onSelect(item.date)}>
      <span>{item.date === today ? '오늘' : Number(item.date.slice(5, 7)) + '.' + item.date.slice(8)}</span>
      <strong>{item.title}</strong>
      <small>{item.meeting ? <UsersRound className="calendar-meeting" size={15} /> : item.automatic ? <Repeat2 size={15} /> : <Clock3 size={15} />}{item.description}</small>
    </button>}</ProgressiveRows>
    <button type="button" className="primary-button" onClick={() => onSelect(today)}>오늘의 캘린더 보기</button>
  </dialog>;
}
