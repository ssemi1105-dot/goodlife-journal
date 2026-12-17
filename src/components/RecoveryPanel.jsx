import { useLayoutEffect, useRef, useState } from 'react';
import { ArchiveRestore, ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { CATEGORY_MAP } from '../data/categoryDefinitions';
import { EVENT_CATEGORY } from '../utils/personalEvents';
import { recordDate } from '../utils/recordUtils';
import ProgressiveRows from './ui/ProgressiveRows';
import './recovery.css';

function RecordLabel({ row }) {
  return <div className="recovery-label">
    <strong>{row?.title || CATEGORY_MAP[row?.category_id]?.label || '제목 없음'}</strong>
    <small>{row?.category_id === EVENT_CATEGORY ? '개인 일정' : CATEGORY_MAP[row?.category_id]?.label} · {row && recordDate(row)}</small>
  </div>;
}

function BackupPreview({ plan, busy, onRestore, onCancel }) {
  const [confirmed, setConfirmed] = useState(false);
  const [limit, setLimit] = useState(10);
  const warn = plan.legacy || plan.missingPhotos > 0;
  return <section className="recovery-preview" aria-label="백업 미리보기">
    <strong>백업 미리보기 · 총 {plan.total}건</strong>
    <div className="recovery-counts">
      <strong>복원 가능 {plan.rows.length}건</strong>
      <span>중복 {plan.duplicates}건</span>
      <span>휴지통 {plan.trashed}건</span>
      <span>제외 {plan.invalid}건</span>
    </div>
    <p>{plan.rows.length ? '새 기록 ' + plan.rows.length + '건' + (plan.photoCount ? '과 사진 ' + plan.photoCount + '장' : '') + '만 추가합니다.' : '추가할 기록이 없습니다.'} 기존 기록과 설정은 그대로 유지됩니다.</p>
    {plan.invalid > 0 && <p>형식이 맞지 않거나 거래 내역이 일치하지 않는 기록은 제외했습니다.</p>}
    {plan.trashed > 0 && <p>휴지통에 있는 기록은 아래 휴지통에서 복구할 수 있어요.</p>}
    {plan.rows.length > 0 && <>
      <div className="recovery-list" aria-label="추가할 기록">
        {plan.rows.slice(0, limit).map(row => <RecordLabel key={row.id} row={row} />)}
        {plan.rows.length > limit && <button type="button" onClick={() => setLimit(limit + 20)}>더 보기</button>}
      </div>
      {warn && <div className="recovery-warning">
        {plan.legacy && <p>계정 정보가 없는 이전 백업입니다. 본인의 파일인지 확인해주세요.</p>}
        {plan.missingPhotos > 0 && <p>백업 파일에 원본 사진 {plan.missingPhotos}장이 없어 해당 사진은 복원되지 않습니다.</p>}
        <label><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={event => setConfirmed(event.target.checked)} />안내를 확인했습니다.</label>
      </div>}
    </>}
    <div className="recovery-actions">
      <button type="button" disabled={busy} onClick={onCancel}>복원 취소</button>
      <button type="button" className="recovery-primary" disabled={busy || !plan.rows.length || (warn && !confirmed)}
        onClick={onRestore}>기록 복원</button>
    </div>
  </section>;
}

export default function RecoveryPanel({ userId, recovery }) {
  const { trash, recoverRecord, purgeRecord, previewBackup, importBackup } = recovery;
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  const running = useRef(false);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function run(status, operation) {
    if (!userId || running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    setMessage(status);
    try {
      const result = await operation();
      if (active.current) setMessage(result || '');
    } catch (err) {
      if (!active.current) return;
      setMessage('');
      setError(err.message || '처리하지 못했습니다. 다시 시도해주세요.');
    } finally {
      running.current = false;
      if (active.current) setBusy(false);
    }
  }

  function readFile(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    run('백업과 현재 기록을 비교하고 있어요.', async () => {
      setPlan(null);
      if (file.size > 100 * 1024 * 1024) throw new Error('100MB 이하의 JSON 백업 파일을 선택해주세요.');
      const text = await file.text();
      if (!active.current) return;
      let payload;
      try { payload = JSON.parse(text.replace(/^\uFEFF/, '')); }
      catch { throw new Error('백업을 읽을 수 없습니다. 원본 JSON 파일인지 확인해주세요.'); }
      const next = await previewBackup(payload);
      if (active.current) setPlan(next);
    });
  }

  function restore() {
    run('기록을 복원하고 있어요.', async () => {
      const { restored, skipped } = await importBackup(plan);
      if (active.current) setPlan(null);
      return '기록 ' + restored + '건을 복원했습니다.' + (skipped ? ' 최신 목록과 비교해 ' + skipped + '건을 건너뛰었습니다.' : '');
    });
  }

  function changeTrash(row, permanent) {
    if (permanent && !window.confirm('이 기록과 사진을 영구 삭제할까요? 휴지통에서 다시 복구할 수 없습니다.')) return;
    run(permanent ? '영구 삭제 중입니다.' : '복구 중입니다.', async () => {
      await (permanent ? purgeRecord(row) : recoverRecord(row));
      return permanent ? '기록을 영구 삭제했습니다.' : '기록을 복구했습니다.';
    });
  }

  return <div className="recovery-panel">
    <input type="file" ref={input} accept=".json,application/json" hidden disabled={busy} onChange={readFile} />
    <button type="button" className="recovery-row" disabled={busy || Boolean(plan)} onClick={() => input.current?.click()}>
      <span className="recovery-icon"><ArchiveRestore size={18} /></span>
      <span><strong>백업에서 복원</strong><small>JSON 파일을 열어 추가할 기록을 확인합니다.</small></span>
      <ChevronRight size={17} />
    </button>
    {plan && <BackupPreview plan={plan} busy={busy} onRestore={restore}
      onCancel={() => { setPlan(null); setMessage(''); setError(''); }} />}
    {message && <p className="recovery-message" role="status">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button type="button" className="recovery-row" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <span className="recovery-icon"><Trash2 size={18} /></span>
      <span><strong>휴지통 {trash.length}건</strong><small>삭제한 기록과 사진을 복구합니다.</small></span>
      {open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
    </button>
    {open && <section aria-label="휴지통 목록" className="recovery-bin">
      <p>{trash.length ? '영구 삭제하기 전까지 보관합니다. 집계와 백업에서는 제외됩니다.' : '휴지통이 비어 있습니다.'}</p>
      <ProgressiveRows rows={trash}>{row => <div key={row.id} className="recovery-item">
        <RecordLabel row={row.data?.record} />
        <div className="recovery-actions">
          <button type="button" disabled={busy || Boolean(plan)} onClick={() => changeTrash(row, false)}>복구</button>
          <button type="button" className="recovery-danger" disabled={busy || Boolean(plan)} onClick={() => changeTrash(row, true)}>영구 삭제</button>
        </div>
      </div>}</ProgressiveRows>
      {plan && <p>미리보기를 닫은 뒤 휴지통을 변경할 수 있습니다.</p>}
    </section>}
  </div>;
}
