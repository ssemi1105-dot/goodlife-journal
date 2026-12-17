import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Check, ChevronDown, ChevronRight, Copy, KeyRound, Plus, RefreshCw } from 'lucide-react';
import { requestTokens } from '../services/museTokens';
import './muse-tokens.css';

const koreaDay = (after = 0) => new Date(Date.now() + (9 + 24 * after) * 3600000).toISOString().slice(0, 10);
const koreaTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const format = value => Number.isFinite(Date.parse(value)) ? koreaTime.format(new Date(value)) : '–';
const permissions = { read: '조회', write: '작성·수정' };

function CopyValue({ value, label }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus('복사했어요.');
    } catch { setStatus('위의 내용을 길게 누르거나 선택해서 직접 복사해주세요.'); }
  }
  return <div className="muse-copy">
    <code translate="no">{value}</code>
    <button type="button" onClick={copy} aria-label={label + ' 복사'}>
      {status === '복사했어요.' ? <Check size={17} /> : <Copy size={17} />}{label} 복사
    </button>
    {status && <small role="status">{status}</small>}
  </div>;
}

function IssueForm({ issue, cancel, busy }) {
  const [name, setName] = useState('Muse');
  const [date, setDate] = useState(() => koreaDay(30));
  const [unlimited, setUnlimited] = useState(false);
  const [scopes, setScopes] = useState(['read']);
  const valid = name.trim() && scopes.length && (unlimited || (date && date >= koreaDay()));
  function submit(event) {
    event.preventDefault();
    if (busy || !valid) return;
    issue({ name: name.trim(), scopes, expires_at: unlimited ? null : new Date(date + 'T23:59:59.999+09:00').toISOString() });
  }
  return <form className="muse-stack" aria-label="개인 API 토큰 발급" autoComplete="off" onSubmit={submit}>
    <label className="muse-field">토큰 이름
      <input type="text" required maxLength={60} value={name} placeholder="예) Muse" disabled={busy}
        onChange={event => setName(event.target.value)} />
    </label>
    <fieldset disabled={busy}>
      <legend>권한</legend>
      <div className="muse-scopes">
        {Object.entries(permissions).map(([scope, label]) => (
          <label key={scope} className="muse-check">
            <input type="checkbox" checked={scopes.includes(scope)} onChange={event => setScopes(event.target.checked
              ? [...scopes, scope] : scopes.filter(item => item !== scope))} />
            {label}
          </label>
        ))}
      </div>
      <small>기록을 확인하고 입력하려면 두 권한을 모두 선택하세요.</small>
      {!scopes.length && <small role="alert">권한을 하나 이상 선택해주세요.</small>}
    </fieldset>
    <div>
      <label className="muse-field">만료일
        <input type="date" required disabled={busy || unlimited} min={koreaDay()} max="9999-12-31"
          value={unlimited ? '' : date} onChange={event => setDate(event.target.value)} />
      </label>
      <label className="muse-check"><input type="checkbox" checked={unlimited} disabled={busy}
        onChange={event => setUnlimited(event.target.checked)} />만료일 없음</label>
      <small>{unlimited ? '직접 폐기할 때까지 사용할 수 있어요.' : '한국 시간으로 만료일 밤 11시 59분까지 유효해요.'}</small>
    </div>
    <div className="muse-actions">
      <button type="button" onClick={cancel} disabled={busy}>취소</button>
      <button className="muse-primary" type="submit" disabled={busy || !valid}>{busy ? '발급 중…' : '토큰 발급'}</button>
    </div>
  </form>;
}

function TokenRow({ row, confirming, confirm, revoke, busy }) {
  const expired = Date.parse(row.expires_at) <= Date.now();
  const inactive = row.revoked_at ? '폐기됨' : expired ? '만료됨' : '';
  return <li className="muse-row">
    <div className="muse-row-heading">
      <strong>{row.name}</strong>
      <span className={inactive ? '' : 'muse-active'}>{inactive || '사용 가능'}</span>
    </div>
    <p><code>{row.token_prefix}…</code> · {row.scopes.map(scope => permissions[scope]).join(' / ')}</p>
    <small>발급 {format(row.created_at)}</small>
    <small>{row.expires_at ? '만료 ' + format(row.expires_at) : '만료일 없음'}</small>
    <small>{row.last_used_at ? '최근 사용 ' + format(row.last_used_at) : '사용 기록 없음'}</small>
    {row.revoked_at ? <small>폐기 {format(row.revoked_at)}</small>
      : confirming ? <div className="muse-stack muse-confirm" role="group" aria-label="토큰 폐기 확인">
        <p>이 토큰을 폐기할까요? 즉시 사용할 수 없게 되고, 기존 기록은 그대로 유지돼요.</p>
        <div className="muse-actions">
          <button type="button" disabled={busy} onClick={() => confirm('')}>취소</button>
          <button type="button" className="muse-danger" disabled={busy} onClick={() => revoke(row.id)}>
            {busy ? '폐기 중…' : '폐기하기'}
          </button>
        </div>
      </div> : <button type="button" className="muse-danger" disabled={busy} onClick={() => confirm(row.id)}>
        토큰 폐기
      </button>}
  </li>;
}

function TokenManager({ userId }) {
  const pending = useRef(null);
  const secretPanel = useRef(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [rows, setRows] = useState(null);
  const [issuing, setIssuing] = useState(false);
  const [confirming, setConfirming] = useState('');
  const [secret, setSecret] = useState('');

  async function run(method, body) {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(method);
    setError('');
    const timeout = setTimeout(() => request.abort(), 20000);
    try {
      const result = await requestTokens(userId, method, body, request.signal);
      if (pending.current !== request) return;
      if (method === 'POST') {
        setRows(previous => [result.row, ...previous]);
        setIssuing(false);
        setSecret(result.token);
      } else if (method === 'PATCH') {
        setRows(previous => previous.map(row => row.id === result.id ? result : row));
      } else setRows(result);
      setConfirming('');
    } catch (err) {
      if (pending.current !== request) return;
      // A lost issue/revoke response may follow a successful write. Re-read
      // the list rather than retrying the write or exposing stale account data.
      if (err.code !== 'invalid_input') {
        setRows(null);
        setIssuing(false);
        setConfirming('');
      }
      setError(!err.code || err.name === 'AbortError' ? '서버 응답을 확인하지 못했어요. 목록을 새로고침해주세요.' : err.message);
    } finally {
      clearTimeout(timeout);
      if (pending.current === request) {
        pending.current = null;
        setBusy('');
      }
    }
  }

  useLayoutEffect(() => {
    run('GET');
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [userId]);

  useLayoutEffect(() => {
    if (!secret) return;
    secretPanel.current.focus({ preventScroll: true });
    secretPanel.current.scrollIntoView({ block: 'nearest' });
  }, [secret]);

  if (secret) return <div className="muse-stack muse-secret" ref={secretPanel} tabIndex={-1} role="group" aria-label="발급된 토큰">
    <strong>토큰은 지금 한 번만 보여드려요.</strong>
    <p>Muse에 Bearer 인증용 비밀값으로 저장하세요. 채팅창에는 붙여넣지 마세요.</p>
    <CopyValue value={secret} label="토큰" />
    <button type="button" className="muse-primary" onClick={() => setSecret('')}>저장했어요</button>
  </div>;

  const locked = Boolean(busy);
  return <div className="muse-stack">
    <p>병원·월급을 포함한 내 생활 기록에 접근할 수 있어요. 친구 기록과 개인 일정은 제외돼요. 기록은 삭제할 수 없어요.</p>
    {error && <p role="alert">{error}</p>}
    {busy === 'GET' && <p role="status">토큰 목록을 불러오는 중이에요.</p>}
    {issuing ? <IssueForm busy={locked} issue={body => run('POST', body)} cancel={() => { setIssuing(false); setError(''); }} />
      : <>
        {rows && <>
          <CopyValue label="API 주소" value={window.location.origin + '/api/v1'} />
          <button type="button" disabled={locked} className="muse-primary" onClick={() => { setConfirming(''); setIssuing(true); }}>
            <Plus size={18} />새 토큰 발급
          </button>
        </>}
        {(rows || error) && <div className="muse-row-heading">
          <strong>내 토큰{rows && ' ' + rows.length + '개'}</strong>
          <button type="button" className="muse-refresh" aria-label="토큰 목록 새로고침" disabled={locked} onClick={() => run('GET')}>
            <RefreshCw size={16} />새로고침
          </button>
        </div>}
        {rows?.length === 0 && <small>아직 발급한 토큰이 없어요.</small>}
        {rows?.length > 0 && <ul className="muse-stack" aria-label="내 토큰 목록">
          {rows.map(row => <TokenRow key={row.id} row={row} busy={locked} confirming={confirming === row.id}
            confirm={setConfirming} revoke={id => run('PATCH', { id, revoked: true })} />)}
        </ul>}
      </>}
  </div>;
}

export default function MuseTokens({ userId }) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    // Drop one-time secrets and abort pending requests before a bfcache snapshot.
    const hide = () => flushSync(() => setOpen(false));
    window.addEventListener('pagehide', hide);
    return () => window.removeEventListener('pagehide', hide);
  }, []);
  return <section className="muse-tokens" aria-label="개인 API 토큰">
    <button type="button" className="muse-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <KeyRound size={20} /><strong>Muse API 토큰</strong>
      <span>{open ? '접기' : '관리'}</span>{open ? <ChevronDown size={17} /> : <ChevronRight size={17} />}
    </button>
    {open && <TokenManager key={userId} userId={userId} />}
  </section>;
}
