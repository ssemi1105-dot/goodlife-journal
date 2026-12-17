import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/supabaseClient';
import { groupTftDays } from '../utils/tftDays';

const messages = {
  UNAUTHORIZED: 'Goodlife 로그인 상태를 다시 확인해 주세요.',
  INVALID: 'Riot ID와 태그를 다시 확인해 주세요.',
  CONFLICT: '다른 동기화나 기존 연결과 겹쳤어요. 저장된 전적을 새로고침해 주세요.',
  NOT_READY: 'Riot API 연결을 준비하고 있어요.',
  RIOT_KEY: 'Riot 서버 인증에 실패했어요. 서버의 API 키 설정을 확인해 주세요.',
  RIOT_NOT_FOUND: '해당 Riot ID를 찾지 못했어요. 게임 이름과 태그를 확인해 주세요.',
  RIOT_RATE_LIMIT: '요청 간격을 두고 있어요. 잠시 후 다시 시도해 주세요.',
  RIOT_UNAVAILABLE: '지금 Riot 전적을 가져올 수 없어요. 잠시 후 다시 시도해 주세요.',
};
const unavailable = '저장된 롤체 전적을 확인하지 못했어요. 새로고침해 주세요.';

async function request(userId, body) {
  const session = (await supabase.auth.getSession()).data?.session;
  if (!userId || session?.user?.id !== userId || !session.access_token) throw new Error('UNAUTHORIZED');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), body.action === 'sync' ? 45000 : 15000);
  try {
    const response = await fetch(SUPABASE_URL + '/functions/v1/tft-history', {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: controller.signal,
    });
    if (response.status === 401) throw new Error('UNAUTHORIZED');
    const data = await response.json();
    const cooldown = Number.isSafeInteger(data?.retryAfter) && data.retryAfter > 0
      ? { availableAt: Date.now() + data.retryAfter * 1000 } : {};
    if (!response.ok || data?.error) throw Object.assign(new Error(data?.error), cooldown);
    const { ready, matches, profile } = data;
    if (typeof ready !== 'boolean' || !Array.isArray(matches)
      || (profile !== null && (typeof profile?.calendar_enabled !== 'boolean'
        || (profile.last_synced_at && !Number.isFinite(Date.parse(profile.last_synced_at)))))) throw new Error();
    return { ready, matches, profile, ...cooldown };
  } finally { clearTimeout(timer); }
}

const initial = { profile: null, matches: [], ready: false, busy: false, loading: true, revision: 0, error: '', message: '' };

export function useTft(userId, view) {
  const [state, setState] = useState(initial);
  const pending = useRef(null);
  const currentView = useRef(view);
  const run = useCallback(async (body, auto = false) => {
    if (pending.current || !userId) return false;
    const requestId = {};
    pending.current = requestId;
    const active = () => pending.current === requestId;
    const update = patch => setState(previous => ({ ...previous, ...patch }));
    update({ busy: true, error: '', message: '' });
    try {
      const data = await request(userId, body);
      if (!active()) return false;
      const { profile, ready } = data;
      const message = body.action === 'save' ? '내 Riot ID를 저장했어요.'
        : body.action === 'calendar' ? (profile.calendar_enabled ? '캘린더에 전적 요약을 표시해요.' : '캘린더에서 전적 요약을 숨겼어요.')
        : body.action === 'sync' ? '전적을 동기화했어요.' : '';
      const notify = body.action === 'calendar' || (body.action === 'sync' && profile.calendar_enabled);
      setState(previous => ({ ...previous, ...data, busy: false, loading: false, message,
        revision: previous.revision + (notify ? 1 : 0) }));
      // Only a successful manual first import opts this player into refresh on visit.
      if (auto && currentView.current === 'tft' && ready && profile?.last_synced_at
        && Date.now() - Date.parse(profile.last_synced_at) >= 600000) {
        pending.current = null;
        return run({ action: 'sync', older: false });
      }
      return true;
    } catch (err) {
      if (active()) update({ busy: false, loading: false, ...(err.availableAt ? { availableAt: err.availableAt } : {}),
        error: Object.hasOwn(messages, err.message) ? messages[err.message] : unavailable });
      return false;
    } finally {
      if (active()) pending.current = null;
    }
  }, [userId]);

  // Journal is keyed by user. Drop late results on logout, including automatic follow-ups.
  useEffect(() => () => { pending.current = null; }, [userId]);
  useEffect(() => {
    currentView.current = view;
    if (!['tft', 'calendar'].includes(view)) return;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') run({ action: 'status' }, view === 'tft');
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [view, run]);
  const days = useMemo(() => state.profile?.calendar_enabled
    ? Object.fromEntries(groupTftDays(state.matches).map(day => [day.date, day])) : {}, [state.profile, state.matches]);
  return { ...state, days, refresh: () => run({ action: 'status' }),
    saveProfile: (gameName, tagLine) => run({ action: 'save', gameName, tagLine }),
    toggleCalendar: enabled => run({ action: 'calendar', enabled }), sync: (older = false) => run({ action: 'sync', older }) };
}
