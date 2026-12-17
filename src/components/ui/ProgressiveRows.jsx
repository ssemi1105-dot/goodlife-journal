import { useEffect, useRef, useState } from 'react';

// Limit mounted cards, never the input to search, period summaries or exports.
export default function ProgressiveRows({ rows, children, pageSize = 24 }) {
  const [limit, setLimit] = useState(pageSize);
  const more = useRef(null);
  const hasMore = rows.length > limit;
  useEffect(() => {
    const target = more.current;
    if (!target || !hasMore || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setLimit(current => current === limit ? current + pageSize : current);
      }
    }, { root: target.closest('.modal-record-list, .workout-month-entries, .kpass-transactions'), rootMargin: '0px 0px 200px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [limit, pageSize, hasMore]);

  return <>
    {rows.slice(0, limit).map(children)}
    {hasMore && <button type="button" className="records-more" ref={more} onClick={() => setLimit(limit + pageSize)}>
      더 보기 <span>{limit.toLocaleString('ko-KR')} / {rows.length.toLocaleString('ko-KR')}</span>
    </button>}
  </>;
}
