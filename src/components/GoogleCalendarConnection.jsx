import { useCallback, useEffect, useRef, useState } from 'react';
import { CalendarDays, Check, ExternalLink, X } from 'lucide-react';
import { disconnectCalendar, getCalendarStatus, startCalendarLink } from '../services/googleCalendar';
import './google-calendar.css';

export default function GoogleCalendarConnection({ userId, result, onDismissResult }) {
  const panel = useRef(null);
  const pending = useRef(null);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState('check');
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [revoked, setRevoked] = useState(null);

  const run = useCallback(async action => {
    if (pending.current || !userId) return;
    const request = {};
    pending.current = request;
    setBusy(action);
    setError('');
    setRevoked(null);
    if (action === 'check') setStatus(null);
    try {
      if (action === 'link') {
        await startCalendarLink(userId, () => pending.current === request);
        // Keep the button locked while the current tab navigates to Google.
        return;
      }
      if (action === 'disconnect') {
        const response = await disconnectCalendar(userId);
        if (pending.current !== request) return;
        setStatus(previous => ({ connected: false, configured: previous.configured }));
        setRevoked(response.revoked === true);
      } else {
        const response = await getCalendarStatus(userId);
        if (pending.current !== request) return;
        setStatus(response);
      }
    } catch (err) {
      if (pending.current !== request) return;
      // A lost response can mean the disconnect has already succeeded.
      if (action === 'disconnect') setStatus(null);
      setError(err?.message || 'Google 계정 연결 상태를 확인하지 못했어요.');
    }
    pending.current = null;
    setBusy('');
    setConfirming(false);
  }, [userId]);

  useEffect(() => {
    function refresh() {
      pending.current = null;
      setConfirming(false);
      run('check');
    }
    function onPageShow(event) {
      if (event.persisted) refresh();
    }
    refresh();
    window.addEventListener('pageshow', onPageShow);
    return () => {
      pending.current = null;
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [run]);

  useEffect(() => {
    if (!result) return;
    const frame = requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'center' }));
    return () => cancelAnimationFrame(frame);
  }, [result]);

  function select(action) {
    if (busy) return;
    if (result) onDismissResult?.();
    if (action === 'confirm') {
      setError('');
      setConfirming(true);
    } else {
      run(action);
    }
  }

  const connected = Boolean(status?.connected);
  const label = busy === 'check' ? '확인 중' : connected ? '연결됨'
    : !status ? '확인 필요' : status.configured ? '연결 전' : '준비 중';

  return (
    <section className="google-calendar-connection" aria-label="Google 캘린더" ref={panel}>
      <header>
        <CalendarDays size={21} aria-hidden="true" />
        <h3>Google 캘린더</h3>
        <span className={connected ? 'gc-linked' : ''} role="status">
          {connected && <Check size={14} aria-hidden="true" />}{label}
        </span>
      </header>
      {connected && status.email && <strong className="gc-email">{status.email}</strong>}
      {result && (
        <div className="gc-result" role={result.success ? 'status' : 'alert'}>
          <span>{result.message}</span>
          <button type="button" onClick={onDismissResult} aria-label="연결 결과 닫기"><X size={18} /></button>
        </div>
      )}
      {error && <p className="gc-error" role="alert">{error}</p>}
      {revoked === true && <p role="status">Google 계정 연결을 해제했어요.</p>}
      {revoked === false && (
        <div className="gc-manual" role="alert">
          Goodlife에서 연결을 해제했어요. Google 계정에서도 Goodlife의 접근 권한을 해제해주세요.
          <a href="https://myaccount.google.com/connections" target="_blank" rel="noopener noreferrer">
            Google 계정에서 권한 해제<ExternalLink size={15} aria-hidden="true" />
          </a>
        </div>
      )}
      {confirming ? (
        <>
          <p>연결을 해제할까요? Goodlife에 저장된 일정과 생활 기록은 그대로 남아요.</p>
          <div className="gc-actions" role="group" aria-label="연결 해제 확인">
            <button type="button" disabled={Boolean(busy)} onClick={() => setConfirming(false)}>취소</button>
            <button type="button" className="gc-remove" disabled={Boolean(busy)} onClick={() => select('disconnect')}>
              {busy ? '해제 중…' : '해제하기'}
            </button>
          </div>
        </>
      ) : (
        <>
          {status && !status.configured && <p>Google 캘린더 연결을 위한 서버 설정이 필요해요.</p>}
          {status?.configured && (
            <p>
              {connected
                ? '재승인할 때는 같은 Google 계정을 선택해주세요.'
                : 'Goodlife 로그인은 유지돼요. 본인 계정을 선택해주세요.'}
              {' '}일정과 생활 기록은 아직 Google로 전송되지 않아요.
            </p>
          )}
          {busy !== 'check' && (
            <div className="gc-actions">
              {status?.configured ? (
                <button type="button" className={connected ? 'gc-renew' : 'gc-connect'} disabled={Boolean(busy)} onClick={() => select('link')}>
                  {busy === 'link' ? 'Google로 이동 중…' : connected ? '권한 재승인' : 'Google 계정 연결'}
                </button>
              ) : <button type="button" onClick={() => select('check')}>다시 확인</button>}
              {connected && <button type="button" disabled={Boolean(busy)} onClick={() => select('confirm')}>연결 해제</button>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
