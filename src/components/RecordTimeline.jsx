import { Fragment, useLayoutEffect, useMemo, useRef } from 'react';
import { ArrowLeft, ChevronRight, LayoutGrid, Search } from 'lucide-react';
import { CATEGORY_MAP } from '../data/categoryDefinitions';
import { getCategoryNavigation } from '../utils/categoryNavigation';
import { buildRecordTimeline, timelineDateLabel } from '../utils/recordTimeline';
import { todayIso } from '../utils/recordUtils';
import RecordCard from './RecordCard';
import ProgressiveRows from './ui/ProgressiveRows';
import './recordTimeline.css';

export default function RecordTimeline({
  records, ready, settings, filter = '', onFilter, onBrowse, onSearch, onOpen, onEdit, onDelete, onOpenCategory, onBack,
}) {
  const screen = useRef(null);
  const filters = useRef(null);
  const today = todayIso();
  const { rows, byCategory } = useMemo(() => buildRecordTimeline(records), [records]);
  const selected = Object.hasOwn(CATEGORY_MAP, filter) ? CATEGORY_MAP[filter] : null;
  const categories = useMemo(() => getCategoryNavigation(records, settings).all
    .filter(({ category }) => byCategory.has(category.id) || category.id === filter),
  [records, settings, byCategory, filter]);
  const visible = selected ? byCategory.get(filter) || [] : rows;

  // Keep an off-screen selection visible when returning from a category.
  useLayoutEffect(() => {
    const strip = filters.current;
    const active = strip.querySelector('[aria-pressed=true]');
    if (!active) return;
    const left = active.offsetLeft;
    const right = left + active.offsetWidth;
    if (left < strip.scrollLeft + 6 || right > strip.scrollLeft + strip.clientWidth - 18) {
      strip.scrollLeft = left - (strip.clientWidth - active.offsetWidth) / 2;
    }
  }, [filter, categories]);

  function select(id) {
    screen.current.scrollTop = 0;
    onFilter(id);
  }

  return <main ref={screen} className="screen record-timeline">
    <header className="sub-header">
      <button type="button" className="icon-button" onClick={onBack} aria-label="뒤로"><ArrowLeft size={21} /></button>
      <h1>기록 모아보기</h1>
      <button type="button" className="icon-button" aria-label="기록 검색" onClick={onSearch}><Search size={20} /></button>
    </header>
    <div className="timeline-toolbar">
      <div ref={filters} className="timeline-filters" role="group" aria-label="카테고리별 기록">
        <button type="button" data-category-id="" aria-pressed={!selected} onClick={() => select('')}>전체</button>
        {categories.map(({ category }) => <button type="button" key={category.id} data-category-id={category.id}
          aria-pressed={category.id === filter} onClick={() => select(category.id)}>{category.label}</button>)}
      </div>
      <div className="timeline-context">
        {selected ? <button type="button" className="timeline-detail" onClick={event => onOpenCategory(filter, event.currentTarget)}>
          {selected.label} 상세 보기<ChevronRight size={16} aria-hidden="true" />
        </button> : <span>{ready ? '전체 ' + rows.length.toLocaleString('ko-KR') + '건 · 최신순' : '최신순'}</span>}
        <button type="button" className="timeline-browse" onClick={onBrowse}>
          <LayoutGrid size={16} aria-hidden="true" />전체 카테고리
        </button>
      </div>
    </div>
    {!ready && <p className="timeline-loading" role="status">전체 기록을 불러오고 있어요.</p>}
    {!visible.length && ready && <p className="timeline-empty">{selected ? '이 카테고리에 아직 기록이 없어요.' : '아직 기록이 없어요.'}
      <span>아래 + 버튼으로 첫 기록을 남겨보세요.</span>
    </p>}
    <ProgressiveRows key={filter} rows={visible}>{({ record, period }, index) => {
      const first = visible[index - 1]?.period !== period;
      const last = visible[index + 1]?.period !== period;
      return <Fragment key={record.id}>
        {first && <h2 className="timeline-date" data-period={period || 'undated'}>{timelineDateLabel(period, today)}</h2>}
        <div className={'timeline-row' + (first ? ' is-first' : '') + (last ? ' is-last' : '')}
          data-period={period || 'undated'} data-record-id={record.id}>
          <RecordCard record={record} homePreview day={period.length === 10 ? period : undefined}
            onOpen={onOpen} onEdit={onEdit} onDelete={onDelete} />
        </div>
      </Fragment>;
    }}</ProgressiveRows>
  </main>;
}
