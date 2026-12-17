import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X } from 'lucide-react';
import { getCategoryNavigation } from '../utils/categoryNavigation';
import CategoryIcon from './ui/CategoryIcon';
import './category-picker.css';

const ALIASES = {
  investment: ['주식', '매수', '매도'], video: ['영화', '드라마'], shopping: ['영수증', '구매'],
  exercise: ['몸무게'], dining: ['식당', '식사'], workMeal: ['회사밥', '점심'],
  workout: ['헬스', '러닝', '걷기'], vehicle: ['자동차', '주유'], salary: ['급여'],
  kpass: ['케이패스', 'K패스', '교통비'], annual_leave: ['휴가', '반차'], hospital: ['진료', '의료비'],
};
const initials = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const normalize = text => text.normalize('NFC').toLowerCase().replace(/[\s-]+/g, '');

function matches(category, term) {
  return [category.label, ...(ALIASES[category.id] || [])].some(label => {
    const text = normalize(label);
    return text.includes(term) || text.replace(/[가-힣]/g, ch => initials[Math.floor((ch.charCodeAt(0) - 0xac00) / 588)]).includes(term);
  });
}

function pickerGroups(records, settings) {
  const { all, favorites, frequent } = getCategoryNavigation(records, settings);
  const visible = all.filter(item => !item.hidden).map(item => item.category);
  const latest = new Map();
  for (const record of records) {
    // A backdated entry can still be the category the user just added.
    const time = Date.parse(record.created_at || record.occurred_on) || 0;
    if (!latest.has(record.category_id) || latest.get(record.category_id) < time) latest.set(record.category_id, time);
  }
  const recent = visible.filter(category => latest.has(category.id))
    .sort((a, b) => latest.get(b.id) - latest.get(a.id));
  const pinned = favorites.map(item => item.category);
  const quick = [...new Set([...recent.slice(0, 3), ...pinned.slice(0, 3),
    ...frequent.map(item => item.category), ...pinned, ...recent])].slice(0, 8);
  return { quick, rest: visible.filter(category => !quick.includes(category)), visible };
}

export default function CategoryPicker({ settings, records = [], onClose, onSelect }) {
  const [query, setQuery] = useState('');
  const heading = useId();
  const dialog = useRef(null);
  const search = useRef(null);
  const scroll = useRef(null);
  const close = useRef(null);
  const { quick, rest, visible } = useMemo(() => pickerGroups(records, settings), [records, settings]);
  const term = normalize(query);
  const results = term ? visible.filter(category => matches(category, term)) : [];

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const app = document.querySelector('.app-shell');
    const inert = app?.inert;
    if (app) app.inert = true;
    // Do not summon the mobile keyboard until the user taps the search box.
    dialog.current.focus({ preventScroll: true });
    return () => {
      if (app) app.inert = inert;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => { scroll.current.scrollTop = 0; }, [term]);

  function handleKey(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'Enter' && event.target === search.current && results.length === 1) {
      event.preventDefault();
      onSelect(results[0].id, scroll.current.querySelector('button'));
    } else if (event.key === 'Tab') {
      const controls = dialog.current.querySelectorAll('button, input');
      const last = controls[controls.length - 1];
      if (event.shiftKey && (event.target === close.current || event.target === dialog.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && event.target === last) {
        event.preventDefault();
        close.current.focus();
      }
    }
  }

  function group(title, categories) {
    if (!categories.length) return null;
    return <section aria-label={title}>
      <h3>{title}</h3>
      <div className="quick-add-grid">
        {categories.map(category => <button type="button" className="category-tile" key={category.id}
          data-category-id={category.id} onClick={event => onSelect(category.id, event.currentTarget)}>
          <CategoryIcon categoryId={category.id} /><strong>{category.label}</strong>
        </button>)}
      </div>
    </section>;
  }

  return createPortal(
    <div className="journal-ui quick-add-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="quick-add-sheet" ref={dialog} role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1}
        data-transition-surface="picker-surface" style={{ viewTransitionName: 'picker-surface' }} onKeyDown={handleKey}>
        <header>
          <h2 id={heading}>카테고리 선택</h2>
          <button type="button" ref={close} onClick={onClose} aria-label="닫기"><X size={22} /></button>
        </header>
        <div className="quick-add-search">
          <Search size={19} aria-hidden="true" />
          <input ref={search} aria-label="카테고리 검색" placeholder="카테고리 이름 또는 초성" autoComplete="off"
            enterKeyHint="go" value={query} onChange={event => setQuery(event.currentTarget.value)} />
          {query && <button type="button" aria-label="검색어 지우기" onClick={() => {
            setQuery('');
            search.current.focus();
          }}><X size={17} /></button>}
        </div>
        <div ref={scroll} className="quick-add-scroll">
          {!visible.length ? <p>표시할 카테고리가 없습니다. 설정에서 카테고리를 표시해주세요.</p> :
            term ? <div aria-live="polite">
              {group('검색 결과 ' + results.length + '개', results) || <p>일치하는 카테고리가 없습니다.</p>}
            </div> : <>
              {group('빠른 선택', quick)}
              {group(quick.length ? '다른 카테고리' : '전체 카테고리', rest)}
            </>}
        </div>
      </section>
    </div>, document.body,
  );
}
