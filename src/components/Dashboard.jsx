import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bell, BookOpen, ChartNoAxesColumnIncreasing, ChevronRight, ExternalLink, Languages, Plus, Repeat2, Search, X } from 'lucide-react';
import { CATEGORY_MAP } from '../data/categoryDefinitions';
import { formatMoney, recordDate, summarizeCategoryTotals, summarizePeriod, todayIso } from '../utils/recordUtils';
import { recordDateRange } from '../utils/calendarDates';
import RecordCard from './RecordCard';
import CategoryIcon from './ui/CategoryIcon';
import { getCategoryNavigation } from '../utils/categoryNavigation';
import './home.css';

const PERIODS = [
  { key: 'week', label: '주간' },
  { key: 'month', label: '월간' },
  { key: 'quarter', label: '분기별' },
  { key: 'year', label: '연간' },
];

function FinanceSummaryModal({ period, summary, categoryTotals, onClose }) {
  const [breakdownType, setBreakdownType] = useState('expense');
  const breakdownItems = categoryTotals.filter((item) => item[breakdownType] > 0);
  const breakdownLabel = breakdownType === 'expense' ? '지출' : '수입';
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <dialog ref={dialog} className="finance-summary-modal" aria-label={`${period.label} 지출과 수입`} onCancel={onClose}>
        <header className="modal-header">
          <h2>{period.label} 지출과 수입</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="닫기"><X size={22} /></button>
        </header>

        <div className="finance-modal-total">
          <span>{summary.range.start.replaceAll('-', '.')} ~ {summary.range.end.replaceAll('-', '.')}</span>
          <strong>{summary.count.toLocaleString('ko-KR')}건 기록</strong>
        </div>

        <div className={Math.max(summary.expense, summary.income) >= 1_000_000_000 ? 'finance-modal-grid long-total' : 'finance-modal-grid'}>
          <button type="button" aria-pressed={breakdownType === 'expense'} onClick={() => setBreakdownType('expense')}>
            <span>지출</span>
            <strong className="expense-text">{formatMoney(summary.expense)}</strong>
          </button>
          <button type="button" aria-pressed={breakdownType === 'income'} onClick={() => setBreakdownType('income')}>
            <span>수입</span>
            <strong className="income-text">{formatMoney(summary.income)}</strong>
          </button>
        </div>

        <div className="finance-breakdown">
          <h3>카테고리별 {breakdownLabel}</h3>
          {breakdownItems.map((item) => {
            const category = CATEGORY_MAP[item.categoryId];
            return (
              <div key={item.categoryId}>
                <span className="home-breakdown-category"><CategoryIcon categoryId={item.categoryId} />{category?.label || item.categoryId}</span>
                <strong className={breakdownType === 'income' ? 'income-text' : 'expense-text'}>
                  {formatMoney(item[breakdownType])}
                </strong>
              </div>
            );
          })}
          {breakdownItems.length === 0 && (
            <p className="empty-text">이 기간의 {breakdownLabel} 기록이 없습니다.</p>
          )}
        </div>
    </dialog>
  );
}

function HomeSummary({ period, summary, countDays, expenseFirst, onCycle, onDetails }) {
  const count = summary?.count.toLocaleString('ko-KR');
  const cost = summary && formatMoney(summary.expense);
  const days = countDays === 1 ? '하루' : `${countDays}일`;
  return (
    <section className="journal-finance home-summary">
      <header>
        <button type="button" className="journal-period summary-cycle-button" onClick={onCycle} aria-label={`집계 기간 ${period.label}, 다음 기간으로 변경`}>
          {period.label}<Repeat2 size={15} aria-hidden="true" />
        </button>
        <h2>{expenseFirst ? '지출' : '생활 기록'}</h2>
      </header>
      {!summary ? <p className="finance-pending" role="status">전체 기록을 확인한 뒤 합계를 표시합니다.</p> :
        <footer>
          <button type="button" className="home-details" aria-label="통계" aria-haspopup="dialog" onClick={onDetails}>
            <svg className="home-illustration" viewBox="0 0 124 108" aria-hidden="true">
              <use href={`/goodlife-art.svg#gl-${expenseFirst ? 'wallet' : 'journal'}`} />
            </svg>
            <span className={expenseFirst && cost.length > 12 ? 'home-headline long-total' : 'home-headline'}>
              <span>{expenseFirst ? cost : <>{countDays > 0 && `${days} 동안 `}<em>{count}건</em></>}</span>
              <ChevronRight size={18} aria-hidden="true" />
            </span>
            <span className={Math.max(summary.expense, summary.income) >= 10_000_000_000 ? 'journal-finance-values long-total' : 'journal-finance-values'}>
              {expenseFirst
                ? <span><small>생활 기록</small><strong>{count}건</strong></span>
                : <span><small>지출</small><strong className="expense-text">{cost}</strong></span>}
              <span><small>수입</small><strong className="income-text">{formatMoney(summary.income)}</strong></span>
            </span>
          </button>
        </footer>}
    </section>
  );
}

export default function Dashboard({
  profile,
  records,
  settings,
  filters,
  onSearch,
  recordsReady = true,
  onOpenCategory,
  onAdd,
  onOpenRecord,
  onEdit,
  onDelete,
  onOpenTutor,
  japaneseTutorUrl,
  onBrowseCategories,
  onManageCategories,
  today = todayIso(),
  onOpenCalendar,
  onUpcoming,
  hasTodayEvent,
  homePriority = 'records',
}) {
  const [periodIndex, setPeriodIndex] = useState(1);
  const [showFinanceSummary, setShowFinanceSummary] = useState(false);
  const activePeriod = PERIODS[periodIndex];
  const asOf = useMemo(() => new Date(`${today}T12:00:00`), [today]);
  const summary = useMemo(() => recordsReady ? summarizePeriod(records, settings.finance_modes, activePeriod.key, asOf) : null,
    [recordsReady, records, settings.finance_modes, activePeriod, asOf]);
  const categoryTotals = useMemo(() => showFinanceSummary && recordsReady
    ? summarizeCategoryTotals(records, settings.finance_modes, activePeriod.key, asOf) : [],
    [showFinanceSummary, recordsReady, records, settings.finance_modes, activePeriod, asOf]);
  const { countDays, todaysRecords } = useMemo(() => {
    const days = new Set();
    const current = [];
    if (summary) {
      for (const record of records) {
        const span = recordDateRange(record);
        if (!span) continue; // A monthly total or annual grant has no specific day.
        if (span.start <= today && today <= span.end) current.push(record);
        const date = recordDate(record);
        if (date >= summary.range.start && date <= summary.range.end) days.add(date);
      }
    }
    return { countDays: days.size, todaysRecords: current };
  }, [records, summary, today]);
  const showToday = Boolean(onOpenCalendar && todaysRecords.length);

  const navigation = useMemo(() => getCategoryNavigation(records, settings), [records, settings]);

  const hasSearch = Boolean(filters.query || filters.dateFrom || filters.dateTo || filters.minAmount || filters.maxAmount || filters.minRating);

  function cyclePeriod() {
    setPeriodIndex((index) => (index + 1) % PERIODS.length);
  }

  return (
    <main className="screen journal-home home-dashboard">
      <section className="topbar compact-topbar">
        <h1>
          <svg width="30" height="30" viewBox="0 0 34 34" aria-hidden="true">
            <rect x="4" y="3" width="26" height="27" rx="8" fill="#85c6ff" transform="rotate(13 17 17)" />
            <rect x="2" y="5" width="26" height="27" rx="8" fill="var(--accent-light)" transform="rotate(-7 15 19)" />
            <path d="m9 18 4.8 4.4 8-9.5" fill="none" stroke="white" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.8" />
          </svg>
          Goodlife
          <small>{profile?.display_name || '사용자'}님의 기록</small>
        </h1>
        <button type="button" className={hasSearch ? 'search-icon-button is-active' : 'search-icon-button'} onClick={onSearch} aria-label="검색">
          <Search size={22} aria-hidden="true" />
        </button>
        {onUpcoming && <button type="button" className="upcoming-button" onClick={onUpcoming} aria-label="다가오는 일정" aria-haspopup="dialog">
          <Bell size={22} aria-hidden="true" />
          {hasTodayEvent && <i aria-hidden="true" />}
        </button>}
      </section>

      <HomeSummary period={activePeriod} summary={summary} countDays={countDays}
        expenseFirst={homePriority === 'expense'} onCycle={cyclePeriod} onDetails={() => setShowFinanceSummary(true)} />

      <section className="section-block journal-favorites-section">
        <div className="section-title">
          <h2>즐겨찾기</h2>
          <button type="button" className="journal-text-button" onClick={onManageCategories}>편집<ChevronRight size={14} /></button>
        </div>
        <div className="journal-favorites-grid">
          {navigation.favorites.map(({ category }) => (
            <button
              type="button"
              className="journal-favorite-button"
              key={category.id}
              onClick={(event) => onOpenCategory(category.id, event.currentTarget)}
            >
              <CategoryIcon categoryId={category.id} />
              <strong>{category.label}</strong>
            </button>
          ))}
        </div>
        {!navigation.favorites.length && <button type="button" className="journal-empty-favorites" onClick={onManageCategories}><Plus size={18} />즐겨찾기 추가</button>}
      </section>

      <section className="section-block journal-recent-section">
        <div className="section-title">
          {showToday ? <>
            <h2>오늘의 기록 <span>{todaysRecords.length.toLocaleString('ko-KR')}</span></h2>
            <button type="button" className="journal-text-button" onClick={() => onOpenCalendar()} aria-label="오늘의 캘린더 열기">
              {today.slice(5).replace('-', '.')} {'일월화수목금토'[asOf.getDay()]}<ChevronRight size={14} />
            </button>
          </> : <>
            <h2>최근 기록</h2>
            <button type="button" className="journal-text-button" onClick={onSearch}>{recordsReady ? '전체 ' + records.length.toLocaleString('ko-KR') + '건' : '전체 기록 보기'}<ChevronRight size={14} /></button>
          </>}
        </div>
        <div className="record-list">
          {(showToday ? todaysRecords : records).slice(0, 3).map((record) => (
            <RecordCard key={record.id} record={record} homePreview day={showToday ? today : null} onOpen={onOpenRecord} onEdit={onEdit} onDelete={onDelete} />
          ))}
          {recordsReady && records.length === 0 && <p className="empty-text">아직 기록이 없습니다. 첫 기록을 추가해보세요.</p>}
        </div>
        <button type="button" className="journal-add-record" onClick={event => onAdd(null, null, event.currentTarget)}><Plus size={18} />기록 추가</button>
      </section>

      <button type="button" className="journal-frequent-link" onClick={() => onBrowseCategories('frequent')}><ChartNoAxesColumnIncreasing size={23} /><strong>자주 사용한 카테고리 보기</strong><ChevronRight size={17} /></button>

      {(onOpenTutor || japaneseTutorUrl) && <div className="tutor-entry-bar">
        {onOpenTutor && <button type="button" className="tutor-launch-button" onClick={onOpenTutor}><BookOpen size={19} />영어 튜터</button>}
        {japaneseTutorUrl && <a className="tutor-launch-button" href={japaneseTutorUrl} target="_blank" rel="noopener noreferrer" aria-label="일본어 튜터 · 미캉 (새 탭)" title="미캉 일본어 학습 (새 탭)"><Languages size={19} aria-hidden="true" />일본어 튜터<ExternalLink size={13} aria-hidden="true" /></a>}
      </div>}

      {showFinanceSummary && summary && (
        <FinanceSummaryModal
          period={activePeriod}
          summary={summary}
          categoryTotals={categoryTotals}
          onClose={() => setShowFinanceSummary(false)}
        />
      )}

    </main>
  );
}
