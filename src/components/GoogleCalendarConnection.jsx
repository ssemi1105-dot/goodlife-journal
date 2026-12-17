import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ArrowRight, CalendarDays, Check, ExternalLink, RefreshCw, X } from 'lucide-react';
import './google-calendar.css';

function lastSync(value) {
  if (!Number.isFinite(Date.parse(value))) return '';
  return new Date(value).toLocaleString('ko-KR', {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function eventPeriod({ date, endDate, startTime, endTime }) {
  const range = endDate && endDate !== date;
  if (!startTime) return date + (range ? ' ~ ' + endDate : '') + ' · 하루 종일';
  return date + ' ' + startTime + ' ~ ' + (range ? endDate + ' ' : '') + endTime;
}

function Conflict({ item, count, disabled, select }) {
  const [choice, setChoice] = useState('');
  const removing = choice && !item[choice];
  const label = !choice ? '선택한 내용 적용' : !removing ? (choice === 'local' ? 'Goodlife' : 'Google') + ' 일정으로 맞추기'
    : choice === 'local' ? 'Google에서도 삭제' : 'Goodlife 휴지통으로 이동';
  return (
    <div className="gc-conflict" role="group" aria-label="일정 충돌 해결">
      <strong>확인이 필요한 일정 {count}건</strong>
      <p>양쪽에서 같은 일정을 바꿨어요. 두 곳에 적용할 내용을 선택해주세요.</p>
      {['local', 'google'].map(source => (
        <button className="gc-version" type="button" key={source} aria-pressed={choice === source}
          disabled={disabled} onClick={() => setChoice(source)}>
          <span>{source === 'local' ? 'Goodlife' : 'Google'}{choice === source && <Check size={16} aria-hidden="true" />}</span>
          <strong>{item[source]?.title || '삭제됨'}</strong>
          {item[source] && <small>{eventPeriod(item[source])}</small>}
        </button>
      ))}
      <div className="gc-actions">
        <button className={removing ? 'gc-remove' : 'gc-connect'} type="button" disabled={!choice || disabled}
          onClick={() => select('sync', { resolve: { id: item.id, choice } })}>{label}</button>
      </div>
    </div>
  );
}

function SyncControls({ calendarSync, select }) {
  const { enabled, lastSyncedAt, busy, syncing, pauseRequested, more, conflicts, skipped, code } = calendarSync;
  const [recreating, setRecreating] = useState(false);
  const missing = code === 'calendar_missing';
  const reapprove = ['invalid_grant', 'missing_scope', 'account_mismatch'].includes(code);
  const time = lastSync(lastSyncedAt);
  const disabled = Boolean(busy);
  return (
    <div className="gc-sync">
      <div className="gc-summary" role="status">
        <RefreshCw size={17} aria-hidden="true" className={syncing ? 'gc-rotating' : ''} />
        <div>
          <strong>{pauseRequested ? '현재 작업을 마치면 멈춰요' : syncing ? '동기화 중…' : reapprove ? '권한 재승인 필요'
            : missing ? '전용 캘린더 확인 필요' : more ? '남은 일정 불러오는 중' : enabled ? '자동 동기화 켜짐'
            : time ? '동기화 일시 정지' : '전용 캘린더 동기화'}</strong>
          {time && <small>최근 동기화 · {time}</small>}
        </div>
      </div>
      {enabled && conflicts.length > 0 && !missing && !reapprove && (
        <Conflict key={conflicts[0].id} item={conflicts[0]} count={conflicts.length}
          disabled={disabled || code === 'stale_conflict'} select={select} />
      )}
      {enabled && skipped > 0 && <p>반복 일정 등 지원하지 않는 일정 {skipped}건은 건너뛰었어요.</p>}
      {!enabled ? (
        <>
          <p>Google에 ‘Goodlife’ 전용 캘린더를 만들어 사용해요. 앱을 열어 두면 이 캘린더만 동기화돼요.</p>
          <div className="gc-scope">
            <ArrowLeftRight size={17} aria-hidden="true" />
            <p><strong>개인 일정</strong> 제목과 날짜·시간을 양쪽에 반영해요. Google에서 삭제하면 앱의 휴지통으로 옮겨요.</p>
            <ArrowRight size={17} aria-hidden="true" />
            <p><strong>생활 기록</strong> 병원·월급을 포함해 날짜가 있는 모든 기록의 분류와 간단한 제목, 날짜를 Google에 표시해요. 원본은 앱에서만 바꿀 수 있어요.</p>
          </div>
          <p>금액, 사진, 메모 항목은 보내지 않아요.</p>
        </>
      ) : reapprove ? <p>자동 동기화를 멈췄어요. 아래에서 같은 Google 계정의 권한을 다시 승인해주세요.</p>
        : !missing && <p>앱을 열어 두면 Google의 ‘Goodlife’ 캘린더와 자동으로 동기화돼요.</p>}
      {missing && recreating ? (
        <>
          <p>새 전용 캘린더에 현재 일정과 생활 기록을 다시 보낼까요? 기존 Google 캘린더는 그대로 남아요.</p>
          <div className="gc-actions">
            <button type="button" onClick={() => setRecreating(false)}>취소</button>
            <button type="button" className="gc-connect" disabled={disabled}
              onClick={() => { setRecreating(false); select('sync', { enable: true, recreate: true }); }}>새로 만들기</button>
          </div>
        </>
      ) : (
        <div className="gc-actions">
          {!reapprove && <button type="button" disabled={disabled} className="gc-connect"
            onClick={() => select('sync', enabled ? { reload: true } : { enable: true })}>
            {syncing ? '동기화 중…' : enabled ? '지금 동기화' : time ? '동기화 다시 시작' : '동기화 시작'}
          </button>}
          {(enabled || syncing) && <button type="button" disabled={pauseRequested || (disabled && !syncing)}
            onClick={() => select('pause')}>{busy === 'pause' || pauseRequested ? '정지 중…' : '일시 정지'}</button>}
          {missing && <button type="button" disabled={disabled} onClick={() => setRecreating(true)}>새 캘린더 만들기</button>}
        </div>
      )}
    </div>
  );
}

export default function GoogleCalendarConnection({ calendarSync, focusCalendar, result, onDismissResult }) {
  const panel = useRef(null);
  const [confirming, setConfirming] = useState(false);
  const { status, busy, error, revoked, run } = calendarSync;
  useEffect(() => {
    if (!status && !error) run('check');
  }, [status, error, run]);

  useEffect(() => {
    if (!result && !focusCalendar) return;
    const frame = requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [result, focusCalendar]);

  function select(action, options) {
    if (busy && action !== 'pause') return;
    if (result) onDismissResult?.();
    setConfirming(action === 'confirm');
    if (action !== 'confirm') run(action, { ...options, connectedAt: status?.connectedAt });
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
          <p>연결을 해제할까요? 동기화를 멈추고 양쪽에 저장된 일정과 생활 기록은 그대로 남겨요.</p>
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
          {status?.configured && !connected && <p>본인 Google 계정을 연결한 뒤 동기화를 시작할 수 있어요.</p>}
          {connected && status.configured && (status.sync
            ? <SyncControls calendarSync={calendarSync} select={select} />
            : <p>동기화 서버를 준비하고 있어요. 일정과 생활 기록은 아직 Google로 전송되지 않아요.</p>)}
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
