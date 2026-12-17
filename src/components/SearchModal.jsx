import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, RotateCcw, X } from 'lucide-react';
import { filterRecords } from '../utils/recordUtils';
import RecordCard from './RecordCard';
import ProgressiveRows from './ui/ProgressiveRows';

const EMPTY_FILTERS = { query: '', dateFrom: '', dateTo: '', minAmount: '', maxAmount: '', minRating: '' };

export default function SearchModal({
  title, records, recordsReady, initialFilters, onFiltersChange, onClose, onOpen, onEdit, onDelete, covered,
}) {
  const [filters, setFilters] = useState(initialFilters);
  const deferred = useDeferredValue(filters);
  const index = useMemo(() => new WeakMap(), []);
  const results = useMemo(() => filterRecords(records, deferred, index), [records, deferred, index]);
  const panel = useRef(null);
  const list = useRef(null);
  const trigger = useRef(null);
  const backTo = useRef(null);
  const position = useRef(0);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    trigger.current = document.activeElement;
    return () => {
      const target = trigger.current;
      // Wait for the dialog's other layout cleanup to release the app's inert state.
      queueMicrotask(() => {
        if (target?.isConnected && !target.closest('[inert]')) target.focus({ preventScroll: true });
      });
    };
  }, []);

  useLayoutEffect(() => {
    if (covered) return;
    const app = document.querySelector('.app-shell');
    const previous = app?.inert;
    if (app) app.inert = true;
    const scroll = list.current;
    scroll.scrollTop = position.current;
    const previousCard = backTo.current;
    const target = previousCard?.isConnected ? previousCard : previousCard ? scroll : panel.current.querySelector('input');
    target.focus({ preventScroll: true });

    function keyDown(event) {
      if (event.isComposing || document.querySelector('.record-menu-popover')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
      } else if (event.key === 'Tab') {
        const controls = panel.current.querySelectorAll('button:not(:disabled), input, select, [tabindex="0"]');
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }
    document.addEventListener('keydown', keyDown);
    return () => {
      document.removeEventListener('keydown', keyDown);
      if (app) app.inert = previous;
    };
  }, [covered]);

  useLayoutEffect(() => {
    position.current = 0;
    list.current.scrollTop = 0;
  }, [deferred]);

  function change(next) {
    setFilters(next);
    onFiltersChange(next);
  }
  function input(key) {
    return { value: filters[key] ?? '', onChange: event => change({ ...filters, [key]: event.target.value }) };
  }
  function remember(record, element) {
    position.current = list.current.scrollTop;
    backTo.current = element || [...list.current.querySelectorAll('.record-card')][results.indexOf(record)] || list.current;
  }

  return createPortal(
    <div className="journal-ui modal-backdrop journal-search" hidden={covered}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="search-modal" role="dialog" aria-modal="true" aria-label={title} ref={panel}>
        <header className="modal-header">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="닫기"><X size={20} /></button>
        </header>
        <div className="search-form">
          <label className="search-query">
            <Search size={18} aria-hidden="true" />
            <input type="search" {...input('query')} placeholder="검색어" aria-label="검색어" enterKeyHint="search"
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }} />
          </label>
          <div className="mobile-filter-grid">
            <input type="date" {...input('dateFrom')} aria-label="시작일" />
            <input type="date" {...input('dateTo')} aria-label="종료일" />
            <input type="number" {...input('minAmount')} inputMode="numeric" placeholder="최소 금액" aria-label="최소 금액" />
            <input type="number" {...input('maxAmount')} inputMode="numeric" placeholder="최대 금액" aria-label="최대 금액" />
            <select {...input('minRating')} aria-label="최소 평점">
              <option value="">평점 전체</option>
              {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value === 5 ? '5점' : value + '점 이상'}</option>)}
            </select>
            <button type="button" className="search-reset" onClick={() => change({ ...EMPTY_FILTERS })}>
              <RotateCcw size={15} /> 초기화
            </button>
          </div>
        </div>
        <div className="section-title search-result-title">
          <h2>결과</h2>
          <span role="status">{!recordsReady ? '전체 조회 중' : filters !== deferred ? '검색 중' : results.length + '개'}</span>
        </div>
        <div className="record-list modal-record-list" ref={list} tabIndex={-1} aria-label="검색 결과"
          onScroll={event => { if (!covered) position.current = event.currentTarget.scrollTop; }}>
          <ProgressiveRows key={JSON.stringify(deferred)} rows={results}>{record => (
            <RecordCard key={record.id} record={record}
              onOpen={(row, element) => { remember(row, element); onOpen(row, element); }}
              onEdit={row => { remember(row); onEdit(row); }} onDelete={onDelete} />
          )}</ProgressiveRows>
          {recordsReady && results.length === 0 && <p className="empty-text">조건에 맞는 기록이 없습니다.</p>}
        </div>
      </section>
    </div>, document.body,
  );
}
