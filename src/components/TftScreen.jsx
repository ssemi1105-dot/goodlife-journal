import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CalendarDays, ChevronDown, RefreshCw, Trophy } from 'lucide-react';
import { groupTftDays } from '../utils/tftDays';
import CategoryIcon from './ui/CategoryIcon';
import ProgressiveRows from './ui/ProgressiveRows';
import '../styles/tft.css';

const inSeoul = options => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', ...options });
const clock = inSeoul({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const synced = inSeoul({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayLabel = inSeoul({ year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' });

function RiotIdForm({ profile, busy, onSave, onCancel }) {
  const [name, setName] = useState(profile?.game_name || '');
  const [tag, setTag] = useState(profile?.tag_line || '');
  const gameName = name.trim().normalize('NFC');
  const tagLine = tag.trim().replace(/^#/, '').normalize('NFC');
  const nameValid = /^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u.test(gameName) &&
    [...gameName].length >= 3 && [...gameName].length <= 16;
  const tagValid = /^[\p{L}\p{N}]{3,5}$/u.test(tagLine);
  const hint = useId();

  return <form className="tft-stack" onSubmit={async event => {
    event.preventDefault();
    if (!busy && nameValid && tagValid && await onSave(gameName, tagLine)) onCancel();
  }}>
    <h2>내 Riot ID</h2>
    <p>한국 서버에서 사용하는 게임 이름과 # 뒤의 태그를 입력해 주세요.</p>
    <div className="tft-fields">
      <label>게임 이름
        <input value={name} onChange={event => setName(event.target.value)} autoComplete="off" autoCapitalize="none"
          spellCheck={false} disabled={busy} required aria-describedby={hint} placeholder="게임 이름" />
      </label>
      <span aria-hidden="true">#</span>
      <label>태그
        <input value={tag} onChange={event => setTag(event.target.value)} autoComplete="off" autoCapitalize="none"
          spellCheck={false} disabled={busy} required aria-describedby={hint} placeholder="KR1" />
      </label>
    </div>
    <p id={hint} className="tft-hint">
      {name && !nameValid ? '게임 이름은 문자와 숫자 3~16자로 입력해 주세요. 단어 사이는 한 칸만 띄울 수 있어요.'
        : tag && !tagValid ? '태그는 문자와 숫자 3~5자로 입력해 주세요.' : '게임 이름 3~16자 · 태그 3~5자'}
    </p>
    <div className="tft-actions">
      {profile && <button type="button" disabled={busy} onClick={onCancel}>취소</button>}
      <button type="submit" className="tft-primary" disabled={busy || !nameValid || !tagValid}>Riot ID 저장</button>
    </div>
  </form>;
}

function TftAccount({ tft, busy, wait }) {
  const [editing, setEditing] = useState(false);
  const { profile, ready } = tft;
  const lastSync = profile?.last_synced_at;
  const calendarHint = useId();
  const enabled = Boolean(profile?.calendar_enabled);
  return <section className="tft-card tft-stack" aria-label="롤체 연결 설정">
    {!ready && <div className="tft-pending">
      <strong>Riot API 연결 대기 중</strong>
      <p>Riot ID를 미리 저장할 수 있어요. 서버 연결이 끝나면 처음 한 번 ‘전적 동기화’를 눌러 주세요.</p>
    </div>}
    {!profile || (editing && !lastSync)
      ? <RiotIdForm profile={profile} busy={busy} onSave={tft.saveProfile} onCancel={() => setEditing(false)} />
      : <>
        <div className="tft-line">
          <h2>{profile.game_name}<span className="tft-tag">#{profile.tag_line}</span></h2>
          {!lastSync && <button type="button" className="tft-edit" disabled={busy} onClick={() => setEditing(true)}>Riot ID 수정</button>}
        </div>
        {lastSync
          ? <p>최근 동기화 <time dateTime={lastSync}>{synced.format(Date.parse(lastSync))}</time> · 한국 시간</p>
          : <p>첫 동기화에 성공하면 연결한 Riot ID를 바꿀 수 없어요. 내 계정이 맞는지 확인해 주세요.</p>}
        {ready && <>
          <div className="tft-actions">
            <button type="button" className={lastSync ? '' : 'tft-primary'} disabled={busy || wait > 0} onClick={() => tft.sync(false)}>
              <RefreshCw aria-hidden="true" size={16} />전적 동기화
            </button>
          </div>
          <p className="tft-hint">{wait > 0 ? wait + '초 뒤에 전적을 다시 불러올 수 있어요.'
            : lastSync ? '마지막 동기화 후 10분이 지나면 이 화면을 열 때 새 전적을 확인해요.' : '한 번 동기화하면 다음부터 이 화면을 열 때 새 전적을 확인해요.'}</p>
        </>}
      </>}
    {profile && <div className="tft-calendar">
      <button type="button" role="switch" aria-checked={enabled} aria-describedby={calendarHint}
        disabled={busy} onClick={() => tft.toggleCalendar(!enabled)}>
        <CalendarDays size={19} aria-hidden="true" />캘린더 동기화<span aria-hidden="true" />
      </button>
      <p id={calendarHint}>내 캘린더에 하루 한 건씩 전적 요약을 표시해요. Google 동기화가 켜져 있으면 다음 동기화 때 요약이 추가되거나 삭제돼요.</p>
    </div>}
  </section>;
}

function TftSummary({ days }) {
  const games = days.reduce((count, day) => count + day.games, 0);
  const top4 = days.reduce((count, day) => count + day.top4, 0);
  const wins = days.reduce((count, day) => count + day.wins, 0);
  const rate = Math.round(100 * top4 / games);
  return <section className="tft-summary tft-card" aria-label="불러온 전적 요약">
    <div className="tft-line">
      <h2>불러온 전적 {games}판</h2><strong>순방률 {rate}%</strong>
    </div>
    <div className="tft-meter" aria-hidden="true"><span style={{ width: rate + '%' }} /></div>
    <dl>
      <div><dt>순방</dt><dd>{top4}회</dd></div>
      <div><dt>탈락</dt><dd>{games - top4}회</dd></div>
      <div><dt><Trophy size={14} aria-hidden="true" />1위</dt><dd>{wins}회</dd></div>
    </dl>
  </section>;
}

function TftDay({ day }) {
  return <details className="tft-card tft-day">
    <summary>
      <span className="tft-line">
        <time dateTime={day.date}>{dayLabel.format(Date.parse(day.date))}</time>
        <strong>{day.games}판</strong><ChevronDown size={18} aria-hidden="true" />
      </span>
      <span>순방 {day.top4}회 · 탈락 {day.games - day.top4}회 · 1위 {day.wins}회</span>
      <span className="tft-placements" aria-label="최근 경기 순위">
        {day.matches.map(match => <span key={match.match_id} className={match.placement === 1 ? 'tft-first' : match.placement <= 4 ? 'tft-top' : ''}>
          {match.placement}위
        </span>)}
      </span>
    </summary>
    <ul aria-label="경기별 전적">
      {day.matches.map(match => <li key={match.match_id}>
        <time dateTime={match.played_at}>{clock.format(Date.parse(match.played_at))}</time>
        {match.queue_id === 1100 ? '랭크' : '일반'}
        <strong>{match.placement}위 · {match.placement <= 4 ? '순방' : '탈락'}</strong>
      </li>)}
    </ul>
  </details>;
}

export default function TftScreen({ tft, onBack }) {
  const { profile, matches, loading, error, message, ready } = tft;
  const [now, setNow] = useState(Date.now);
  const wait = Math.max(0, Math.ceil(((tft.availableAt || 0) - now) / 1000));
  useEffect(() => {
    if (!tft.availableAt) return;
    let timer;
    function tick() {
      const time = Date.now();
      setNow(time);
      if (time < tft.availableAt) timer = setTimeout(tick, 1000);
    }
    tick();
    return () => clearTimeout(timer);
  }, [tft.availableAt]);
  const busy = Boolean(loading || tft.busy);
  const days = useMemo(() => groupTftDays(matches), [matches]);
  const alert = useRef(null);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  return <main className="screen tft-screen">
    <header className="sub-header">
      <button type="button" className="icon-button" onClick={onBack} aria-label="뒤로"><ArrowLeft size={21} /></button>
      <CategoryIcon categoryId="tft" />
      <h1>롤체 전적</h1>
      <button type="button" className="icon-button" onClick={() => tft.refresh()} disabled={busy}
        aria-label="저장된 전적 새로고침" title="저장된 전적 새로고침"><RefreshCw size={18} /></button>
    </header>
    <div className="tft-stack">
      {error && <p ref={alert} role="alert">{error}</p>}
      {busy ? <p role="status">{loading ? '롤체 전적을 불러오고 있어요.' : '변경 사항을 반영하고 있어요.'}</p>
        : !error && message && <p role="status">{message}</p>}
      {(!loading || profile) && <TftAccount tft={tft} busy={busy} wait={wait} />}
      {days.length > 0 && <TftSummary days={days} />}
      <section className="tft-history tft-stack" aria-label="일별 전적">
        <h2>일별 전적</h2>
        <p>한국 시간 · 일반과 랭크만 집계해요.<br />1~4위는 순방, 5~8위는 탈락이에요. 1위는 순방에 포함돼요.</p>
        {days.length > 0 && <ProgressiveRows rows={days} pageSize={14}>{day => <TftDay key={day.date} day={day} />}</ProgressiveRows>}
        {!days.length && !busy && !error && <p className="tft-card tft-empty">{profile?.last_synced_at
          ? '불러온 경기 중 일반·랭크 전적이 없어요.'
          : '첫 동기화 후 날짜별 판수와 순위를 볼 수 있어요.'}</p>}
        {ready && profile?.next_start != null && <div className="tft-actions">
          <button type="button" onClick={() => tft.sync(true)} disabled={busy || wait > 0}>이전 전적 불러오기{wait > 0 ? ' · ' + wait + '초' : ''}</button>
        </div>}
      </section>
      <footer>Goodlife Journal은 Riot Games의 후원을 받지 않으며, Riot Games 또는 관련 제품의 제작·관리에 공식적으로 참여하는 사람들의 견해를 대변하지 않습니다. Riot Games와 관련 자산은 Riot Games, Inc.의 상표 또는 등록 상표입니다.{' '}
        <a href="https://developer.riotgames.com/policies/general" target="_blank" rel="noopener noreferrer">Riot 개발자 정책</a>
      </footer>
    </div>
  </main>;
}
