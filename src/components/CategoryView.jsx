import { useState } from 'react';
import { CATEGORY_MAP } from '../data/categoryDefinitions';
import { ArrowLeft, Search } from 'lucide-react';
import CategoryIcon from './ui/CategoryIcon';
import { calcAnnualLeave, toNumber } from '../utils/recordUtils';
import InvestmentAccount from './InvestmentAccount';
import RecordCard from './RecordCard';
import SearchModal from './SearchModal';
import { KpassMonthlyList, KpassSummary } from './KpassRecords';
import AnnualLeaveGrid from './AnnualLeaveGrid';
import CategoryRecordSummary from './CategoryRecordSummary';
import TcxImportPanel from './TcxImportPanel';
import { WorkoutMonthlyList } from './WorkoutRecords';

const BODY_METRICS = [
  { id: 'bodyWeight', label: '체중', unit: 'kg', color: '#0f766e' },
  { id: 'armCm', label: '팔', unit: 'cm', color: '#2563eb' },
  { id: 'waistCm', label: '허리', unit: 'cm', color: '#dc2626' },
  { id: 'thighCm', label: '허벅지', unit: 'cm', color: '#7c3aed' },
  { id: 'calfCm', label: '종아리', unit: 'cm', color: '#ca8a04' },
];

function formatBodyValue(value, unit) {
  const number = toNumber(value);
  if (!number) return '-';
  return `${Number.isInteger(number) ? number : number.toFixed(1)}${unit}`;
}

function BodyMetricChart({ metric, points }) {
  const values = points
    .map((point) => ({ ...point, value: toNumber(point.data?.[metric.id]) }))
    .filter((point) => point.value > 0);
  const latest = values[values.length - 1];
  const first = values[0];
  const trend = latest && first ? latest.value - first.value : 0;
  const min = Math.min(...values.map((point) => point.value));
  const max = Math.max(...values.map((point) => point.value));
  const range = Math.max(0.1, max - min);
  const padding = Math.max(range * 0.12, metric.id === 'bodyWeight' ? 0.4 : 0.2);
  const minScale = min - padding;
  const maxScale = max + padding;
  const width = 260;
  const height = 86;
  const xFor = (index) => values.length <= 1 ? width / 2 : (index / (values.length - 1)) * width;
  const yFor = (value) => height - ((value - minScale) / (maxScale - minScale)) * height;
  const path = values
    .map((point, index) => `${index === 0 ? 'M' : 'L'} ${xFor(index).toFixed(1)} ${yFor(point.value).toFixed(1)}`)
    .join(' ');

  return (
    <article className="body-metric-card">
      <header>
        <span>{metric.label}</span>
        <strong>{latest ? formatBodyValue(latest.value, metric.unit) : '-'}</strong>
      </header>
      <div className="body-chart-frame">
        {values.length > 0 ? (
          <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${metric.label} 변화 그래프`}>
            <path className="body-chart-grid" d={`M 0 ${height / 2} H ${width}`} />
            {values.length > 1 && <path className="body-chart-line" d={path} style={{ stroke: metric.color }} />}
            {values.map((point, index) => (
              <circle
                key={`${metric.id}-${point.id || point.occurred_on}-${index}`}
                cx={xFor(index)}
                cy={yFor(point.value)}
                r={values.length === 1 ? 4.5 : 3}
                style={{ fill: metric.color }}
              />
            ))}
          </svg>
        ) : (
          <p>기록 없음</p>
        )}
      </div>
      <footer>
        <span>{values.length > 0 ? `${values.length}회 기록` : '기록 대기'}</span>
        {values.length > 1 && (
          <strong className={trend <= 0 ? 'is-down' : 'is-up'}>
            {trend > 0 ? '+' : ''}{trend.toFixed(1)}{metric.unit}
          </strong>
        )}
      </footer>
    </article>
  );
}

function BodyManagementSummary({ records }) {
  const points = [...records]
    .filter((record) => record.data?.bodyWeight || record.data?.armCm || record.data?.waistCm || record.data?.thighCm || record.data?.calfCm)
    .sort((a, b) => `${a.occurred_on}${a.created_at}`.localeCompare(`${b.occurred_on}${b.created_at}`));
  const latest = points[points.length - 1]?.data || {};

  return (
    <section className="body-management-panel">
      <header>
        <div>
          <p className="eyebrow">Body log</p>
          <h2>체중관리 변화</h2>
        </div>
        <strong>{formatBodyValue(latest.bodyWeight, 'kg')}</strong>
      </header>
      <div className="body-latest-grid">
        {BODY_METRICS.map((metric) => (
          <div key={metric.id}>
            <span>{metric.label}</span>
            <strong>{formatBodyValue(latest[metric.id], metric.unit)}</strong>
          </div>
        ))}
      </div>
      <div className="body-chart-grid-list">
        {BODY_METRICS.map((metric) => (
          <BodyMetricChart key={metric.id} metric={metric} points={points} />
        ))}
      </div>
    </section>
  );
}

function AnnualLeaveSummary({ records, onAdd, onEdit }) {
  const year = new Date().getFullYear();
  const leave = calcAnnualLeave(records, year);
  const grantRecord = records
    .filter((record) => record.data?.recordType === 'grant' && String(record.data?.year) === String(year))
    .sort((a, b) => `${b.updated_at || ''}${b.created_at || ''}`.localeCompare(`${a.updated_at || ''}${a.created_at || ''}`))[0];
  const remainLabel = Number.isInteger(leave.remainDays) ? leave.remainDays : leave.remainDays.toFixed(1);
  const grantLabel = Number.isInteger(leave.grantDays) ? leave.grantDays : leave.grantDays.toFixed(1);
  const usedLabel = Number.isInteger(leave.usedDays) ? leave.usedDays : leave.usedDays.toFixed(1);
  const usedRate = Math.max(0, leave.usedRate);
  const filledRate = Math.min(100, usedRate);

  return (
    <section className="annual-leave-panel">
      <div className="annual-leave-head">
        <span>{year}년 연차 현황</span>
        <button
          type="button"
          className="secondary-button compact"
          onClick={(event) => {
            if (grantRecord) onEdit(grantRecord);
            else onAdd('annual_leave', { recordType: 'grant', year: String(year), grantDays: '' }, event.currentTarget);
          }}
        >
          {grantRecord ? '부여 갱신' : '연차 부여'}
        </button>
      </div>
      <dl className="annual-leave-stats">
        <div><dt>부여</dt><dd>{grantLabel}<small>일</small></dd></div>
        <div><dt>사용</dt><dd>{usedLabel}<small>일</small></dd></div>
        <div><dt>잔여</dt><dd>{remainLabel}<small>일</small></dd></div>
      </dl>
      <div className="annual-leave-meta">
        <span>연차 사용률</span>
        <strong>{usedRate.toFixed(0)}%</strong>
      </div>
      <div className="annual-leave-progress" role="progressbar" aria-label="연차 사용률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={filledRate} aria-valuetext={`${usedRate.toFixed(0)}%`}>
        <span style={{ width: `${filledRate}%` }} />
      </div>
    </section>
  );
}

export default function CategoryView({ categoryId, records, onBack, onAdd, onOpenRecord, onOpenKpassMonth, onOpenWorkoutMonth, onEdit, onDelete, onUpdateRecord, onImportWorkout, quotesPaused = false }) {
  const category = CATEGORY_MAP[categoryId];
  const [showSearch, setShowSearch] = useState(false);
  const [filters, setFilters] = useState({ query: '', dateFrom: '', dateTo: '', minAmount: '', maxAmount: '', minRating: '' });
  const categoryRecords = records.filter((record) => record.category_id === categoryId);
  const isInvestment = categoryId === 'investment';
  const isKpass = categoryId === 'kpass';
  const isAnnualLeave = categoryId === 'annual_leave';
  const isBodyManagement = categoryId === 'exercise';
  const hasSearch = Boolean(filters.query || filters.dateFrom || filters.dateTo || filters.minAmount || filters.maxAmount || filters.minRating);

  return (
    <main className="screen category-screen" data-transition-surface="category-surface" style={{ viewTransitionName: 'category-surface' }}>
      <header className="sub-header mobile-sub-header">
        <button className="icon-button" onClick={onBack} aria-label="뒤로"><ArrowLeft size={21} /></button>
        <CategoryIcon categoryId={category.id} />
        <div className="sub-header-title">
          <p className="eyebrow">Category</p>
          <h1>{category.label}</h1>
        </div>
        <button type="button" className={hasSearch ? 'search-icon-button is-active' : 'search-icon-button'} onClick={() => setShowSearch(true)} aria-label="검색"><Search size={20} /></button>
        <button className="primary-button compact" onClick={(event) => onAdd(categoryId, null, event.currentTarget)}>추가</button>
      </header>

      {isKpass && <KpassSummary records={categoryRecords} />}
      {isAnnualLeave && <AnnualLeaveSummary records={categoryRecords} onAdd={onAdd} onEdit={onEdit} />}
      {isBodyManagement && <BodyManagementSummary records={categoryRecords} />}
      {!isInvestment && !isKpass && !isAnnualLeave && !isBodyManagement && <CategoryRecordSummary categoryId={categoryId} records={categoryRecords} />}
      {categoryId === 'workout' && <TcxImportPanel onImport={onImportWorkout} />}

      {isInvestment ? (
        <InvestmentAccount
          onPriceUpdate={onUpdateRecord}
          paused={quotesPaused}
          records={categoryRecords}
          onOpenRecord={onOpenRecord}
          onEdit={onEdit}
          onDelete={onDelete}
          onAdd={onAdd}
        />
      ) : isKpass ? (
        <KpassMonthlyList records={categoryRecords} onOpenMonth={onOpenKpassMonth} />
      ) : categoryId === 'workout' ? (
        <WorkoutMonthlyList records={categoryRecords} onOpenMonth={onOpenWorkoutMonth} />
      ) : isAnnualLeave ? (
        <AnnualLeaveGrid records={categoryRecords} onOpenRecord={onOpenRecord} onEdit={onEdit} onDelete={onDelete} />
      ) : (
        <section className="record-list">
          {categoryRecords.map((record) => (
            <RecordCard key={record.id} record={record} onOpen={onOpenRecord} onEdit={onEdit} onDelete={onDelete} showCategory={false} />
          ))}
          {categoryRecords.length === 0 && <p className="empty-text">이 카테고리에 기록이 없습니다.</p>}
        </section>
      )}

      {showSearch && (
        <SearchModal
          title={`${category.label} 검색`}
          records={categoryRecords}
          filters={filters}
          onFiltersChange={setFilters}
          onClose={() => setShowSearch(false)}
          onOpen={(record, sourceElement) => {
            setShowSearch(false);
            onOpenRecord(record, sourceElement);
          }}
          onEdit={(record) => {
            setShowSearch(false);
            onEdit(record);
          }}
          onDelete={onDelete}
        />
      )}
    </main>
  );
}
