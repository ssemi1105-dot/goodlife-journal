import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/supabaseClient';
import { CALLBACK, PENDING, RESULT } from './calendarReturn';

const messages = {
  connected: 'Google 계정을 연결했어요.',
  cancelled: 'Google 계정 연결을 취소했어요.',
  expired: '연결 요청이 만료됐어요. 설정에서 다시 시작해주세요.',
  unauthorized: 'Goodlife 로그인 계정을 확인한 뒤 다시 시도해주세요.',
  storage: '이 브라우저에서 탭 저장소를 사용할 수 없어요. 브라우저 설정을 확인해주세요.',
  missing_scope: '캘린더 권한을 허용해야 연결할 수 있어요.',
  missing_refresh_token: 'Google에서 연결 유지 권한을 받지 못했어요. 다시 승인해주세요.',
  identity_failed: 'Google 계정을 확인하지 못했어요. 이메일이 인증된 계정으로 다시 시도해주세요.',
  account_mismatch: '이미 연결한 Google 계정을 선택해주세요. 다른 계정으로 바꾸려면 먼저 연결을 해제해주세요.',
  conflict: '이 Google 계정으로는 연결할 수 없어요. 본인만 사용하는 다른 계정을 선택해주세요.',
  busy: '다른 연결 요청을 처리하고 있어요. 잠시 후 다시 확인해주세요.',
  config_error: 'Google 캘린더 연결을 위한 서버 설정이 필요해요.',
  invalid_grant: 'Google 승인이 만료됐어요. 같은 계정으로 권한을 다시 승인해주세요.',
  unavailable: '연결 상태를 확인할 수 없어요. 네트워크와 서버 설정을 확인해주세요.',
  google_error: 'Google 요청을 완료하지 못했어요. 잠시 후 다시 시도해주세요.',
  sync_disabled: '동기화가 꺼져 있어요. 연결 상태를 다시 확인해주세요.',
  connection_changed: '다른 화면에서 Google 연결이 바뀌었어요. 계정을 다시 확인해주세요.',
  calendar_missing: 'Google에서 전용 캘린더를 찾을 수 없어요. Google 계정과 캘린더 접근 권한을 확인해주세요.',
  remote_conflict: 'Google에서 일정이 바뀌었어요. 다시 동기화해주세요.',
  remote_missing: 'Google에서 일정이 사라졌어요. 다시 동기화해주세요.',
  rate_limited: 'Google 요청이 많아요. 잠시 후 다시 동기화해주세요.',
  sync_error: '동기화를 마치지 못했어요. 잠시 후 다시 동기화해주세요.',
  stale_conflict: '선택하는 동안 일정이 바뀌었어요. 다시 동기화한 뒤 확인해주세요.',
};
export function calendarResult(code) {
  return code ? { success: code === 'connected', message: Object.hasOwn(messages, code) ? messages[code] : messages.google_error } : null;
}
const failure = code => Object.assign(new Error(calendarResult(code || 'unavailable').message), { code });
const nonce = /^[A-Za-z0-9_-]{43}$/;
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

async function accessToken(userId) {
  let session;
  try { session = (await supabase.auth.getSession()).data.session; } catch { throw failure('unauthorized'); }
  if (!userId || session?.user?.id !== userId || !session.access_token) throw failure('unauthorized');
  return session.access_token;
}

async function request(userId, body) {
  const token = await accessToken(userId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), body.action === 'status' ? 12000 : body.action === 'sync' ? 90000 : 35000);
  let response, data;
  try {
    response = await fetch(SUPABASE_URL + '/functions/v1/google-calendar-connect', {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: controller.signal,
    });
    data = await response.json();
  } catch { throw failure('unavailable'); }
  finally { clearTimeout(timeout); }
  if (response.status === 401) throw failure('unauthorized');
  if (response.status === 404 || data?.error === 'config_error') throw failure('config_error');
  if (!response.ok || !data || data.error) {
    const code = typeof data?.error === 'string' && Object.hasOwn(messages, data.error) && data.error !== 'connected'
      ? data.error : 'unavailable';
    throw failure(code);
  }
  return data;
}

function validSync(data) {
  return typeof data?.enabled === 'boolean' && (data.lastSyncedAt == null
    || (typeof data.lastSyncedAt === 'string' && Number.isFinite(Date.parse(data.lastSyncedAt))));
}

function validConflict(conflict) {
  return typeof conflict?.id === 'string' && conflict.id && (conflict.local || conflict.google)
    && [conflict.local, conflict.google].every(event => event === null
      || ['title', 'date', 'endDate', 'startTime', 'endTime'].every(key => typeof event?.[key] === 'string'));
}

export async function getCalendarStatus(userId) {
  try {
    const data = await request(userId, { action: 'status' });
    if (typeof data.connected !== 'boolean' || typeof data.configured !== 'boolean'
      || (data.sync != null && (!validSync(data.sync) || !Number.isFinite(Date.parse(data.connectedAt))))
      || (data.connected && typeof data.email !== 'string')) throw failure('unavailable');
    return data;
  } catch (error) {
    if (error.code === 'config_error') return { connected: false, configured: false };
    throw error;
  }
}

export async function syncCalendar(userId, { enable, recreate, resolve, connectedAt } = {}) {
  const result = await request(userId, {
    action: 'sync', connectedAt,
    ...(enable ? { enable: true } : {}),
    ...(recreate ? { recreate: true } : {}),
    ...(resolve ? { resolve: { id: resolve.id, choice: resolve.choice } } : {}),
  });
  if (!validSync(result) || !result.enabled || typeof result.more !== 'boolean' || typeof result.changed !== 'boolean'
    || !Array.isArray(result.conflicts) || !result.conflicts.every(validConflict)
    || !Number.isInteger(result.skipped) || result.skipped < 0) throw failure('sync_error');
  return result;
}

export async function pauseCalendar(userId, connectedAt) {
  const result = await request(userId, { action: 'pause', connectedAt });
  if (!validSync(result) || result.enabled) throw failure('sync_error');
  return result;
}

export async function startCalendarLink(userId, active = () => true) {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const { authorizationUrl } = await request(userId, { action: 'start', challenge });
  let url;
  try { url = new URL(authorizationUrl); } catch { throw failure('config_error'); }
  const state = url.searchParams.get('state');
  if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth'
    || url.username || url.password || url.hash || !nonce.test(state)
    || url.searchParams.get('redirect_uri') !== location.origin + CALLBACK
    || url.searchParams.get('code_challenge') !== challenge || url.searchParams.get('code_challenge_method') !== 'S256') {
    throw failure('config_error');
  }
  await accessToken(userId);
  if (!active()) return;
  try {
    sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, userId, expiresAt: Date.now() + 600000 }));
  } catch { throw failure('storage'); }
  location.assign(url.href);
}

export async function disconnectCalendar(userId, connectedAt) {
  const result = await request(userId, { action: 'disconnect', connectedAt });
  try { sessionStorage.removeItem(PENDING); } catch { /* The server has already invalidated it. */ }
  return { revoked: result.revoked === true };
}

export async function finishCalendarLink(params) {
  let pending;
  try { pending = JSON.parse(sessionStorage.getItem(PENDING)); } catch { throw failure('storage'); }
  const state = params.get('state');
  if (!pending || !nonce.test(state) || pending.state !== state || params.getAll('state').length !== 1
    || !nonce.test(pending.verifier) || !pending.userId) throw failure('expired');
  const { userId, verifier, expiresAt } = pending;
  sessionStorage.removeItem(PENDING);
  await accessToken(userId);
  let result = 'expired';
  if (expiresAt > Date.now()) {
    if (params.has('error')) {
      result = params.get('error') === 'access_denied' ? 'cancelled' : 'google_error';
      // Only clear our own pending claim. A newer attempt on another device
      // has a different state and verifier. The server also enforces expiry.
      try { await request(userId, { action: 'cancel', state, verifier }); }
      catch { /* An interrupted cancellation still expires on the server. */ }
    } else if (params.getAll('code').length === 1 && params.get('code')) {
      try {
        const data = await request(userId, { action: 'complete', code: params.get('code'), state, verifier });
        result = data.connected === true ? 'connected' : 'google_error';
      } catch (error) {
        result = Object.hasOwn(messages, error.code) ? error.code : 'google_error';
      }
    }
  }
  await accessToken(userId);
  sessionStorage.setItem(RESULT, JSON.stringify({ userId, code: result, expiresAt: Date.now() + 120000 }));
}
