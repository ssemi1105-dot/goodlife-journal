import { APP_VERSION } from '../lib/appVersion.js';

export const AUTH_DIAGNOSTICS_KEY = 'goodlife-auth-diagnostics-v1';
export const AUTH_DIAGNOSTICS_LIMIT = 80;
export const AUTH_DIAGNOSTICS_TTL = 7 * 24 * 60 * 60 * 1000;
const CHANGE_EVENT = 'goodlife-auth-diagnostics';
const STEPS = new Set(['restore_started', 'restore_timeout', 'restore_failed', 'session_ready', 'auth_event', 'profile_failed', 'network_changed', 'visibility_changed', 'lock_snapshot', 'http_started', 'http_finished', 'http_slow', 'http_failed', 'retry_clicked', 'reset_started', 'reset_finished', 'reset_failed']);
const ENUMS = {
  authEvent: ['INITIAL_SESSION', 'SIGNED_IN', 'SIGNED_OUT', 'TOKEN_REFRESHED', 'USER_UPDATED', 'PASSWORD_RECOVERY', 'MFA_CHALLENGE_VERIFIED'],
  operation: ['token', 'user', 'logout', 'signup', 'recover', 'verify', 'resend', 'authorize', 'other_auth'],
  method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
  errorKind: ['network', 'abort', 'lock', 'auth', 'storage', 'other'],
  errorCode: ['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'invalid_credentials', 'bad_jwt', 'over_request_rate_limit', 'request_timeout', 'unexpected_failure'],
  visibility: ['visible', 'hidden', 'prerender'],
  browser: ['Chrome', 'Safari', 'Edge', 'Firefox', 'Samsung', 'Other'],
  os: ['Android', 'iOS', 'Windows', 'macOS', 'Other'],
};

// Project known scalar fields only. Never persist URLs, request/response bodies,
// headers, SDK messages/stacks, account identifiers or arbitrary caller strings.
function sanitize(entry, now) {
  if (!entry || !STEPS.has(entry.step) || !Number.isFinite(entry.at) || entry.at < now - AUTH_DIAGNOSTICS_TTL || entry.at > now + 60000) return null;
  const result = { at: entry.at, step: entry.step };
  if (typeof entry.version === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(entry.version)) result.version = entry.version;
  if (typeof entry.page === 'string' && /^[a-f0-9]{12}$/.test(entry.page)) result.page = entry.page;
  for (const [key, values] of Object.entries(ENUMS)) if (values.includes(entry[key])) result[key] = entry[key];
  for (const key of ['online', 'hasSession']) if (typeof entry[key] === 'boolean') result[key] = entry[key];
  for (const key of ['elapsedMs', 'request', 'heldLocks', 'pendingLocks']) {
    if (Number.isFinite(entry[key]) && entry[key] >= 0) result[key] = Math.min(86400000, Math.round(entry[key]));
  }
  if (Number.isInteger(entry.httpStatus) && entry.httpStatus >= 100 && entry.httpStatus <= 599) result.httpStatus = entry.httpStatus;
  return result;
}

export function createAuthDiagnostics({ storage = () => window.localStorage, now = Date.now, context = () => ({}), page = '', version = APP_VERSION, changed = () => {} } = {}) {
  let memory = [], persistent = true;
  function read() {
    let entries = memory;
    try {
      const raw = persistent ? storage()?.getItem(AUTH_DIAGNOSTICS_KEY) : null;
      if (persistent && !raw) entries = [];
      // A damaged local entry must not cause a large parse or block login.
      if (raw && raw.length <= 65536) {
        const value = JSON.parse(raw);
        if (Array.isArray(value)) entries = value;
      }
    } catch { persistent = false; }
    return entries.map(item => sanitize(item, now())).filter(Boolean).slice(-AUTH_DIAGNOSTICS_LIMIT);
  }
  function persist(entries) {
    memory = entries;
    try { storage().setItem(AUTH_DIAGNOSTICS_KEY, JSON.stringify(entries)); persistent = true; }
    catch { persistent = false; }
  }
  function record(step, details = {}) {
    // Diagnostics are best-effort and may never interrupt auth or a fetch.
    try {
      const entry = sanitize({ ...context(), ...details, at: now(), page, version, step }, now());
      if (!entry) return;
      persist([...read(), entry].slice(-AUTH_DIAGNOSTICS_LIMIT));
      changed();
    } catch { /* Storage or browser diagnostics can be unavailable in private mode. */ }
  }
  function report() {
    const events = read();
    persist(events);
    return { schemaVersion: 1, appVersion: version, exportedAt: new Date(now()).toISOString(), persistent, events };
  }
  function clear() {
    storage().removeItem(AUTH_DIAGNOSTICS_KEY);
    memory = [];
    persistent = true;
    changed();
  }
  return { record, report, clear };
}

export function authErrorDetails(error) {
  const name = error?.name;
  return {
    errorKind: name === 'AbortError' ? 'abort' : name === 'TypeError' || name === 'AuthRetryableFetchError' ? 'network'
      : name === 'NavigatorLockAcquireTimeoutError' ? 'lock' : name === 'AuthApiError' ? 'auth' : 'other',
    errorCode: ENUMS.errorCode.includes(error?.code) ? error.code : undefined,
    httpStatus: error?.status,
  };
}

function browserContext() {
  const ua = navigator.userAgent || '';
  return {
    online: navigator.onLine,
    visibility: document.visibilityState,
    browser: /SamsungBrowser/.test(ua) ? 'Samsung' : /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Other',
    os: /Android/.test(ua) ? 'Android' : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iOS' : /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : 'Other',
  };
}

const pageId = globalThis.crypto?.getRandomValues(new Uint8Array(6));
export const authDiagnostics = createAuthDiagnostics({
  page: pageId ? Array.from(pageId, byte => byte.toString(16).padStart(2, '0')).join('') : '',
  context: browserContext,
  changed: () => window.dispatchEvent(new Event(CHANGE_EVENT)),
});

export function watchAuthEnvironment() {
  const network = () => authDiagnostics.record('network_changed');
  const visibility = () => authDiagnostics.record('visibility_changed');
  window.addEventListener('online', network);
  window.addEventListener('offline', network);
  document.addEventListener('visibilitychange', visibility);
  return () => {
    window.removeEventListener('online', network);
    window.removeEventListener('offline', network);
    document.removeEventListener('visibilitychange', visibility);
  };
}

export function subscribeAuthDiagnostics(listener) {
  window.addEventListener(CHANGE_EVENT, listener);
  return () => window.removeEventListener(CHANGE_EVENT, listener);
}

export function recordAuthLocks(storageKey) {
  // Observe counts only; do not acquire/steal locks or record client IDs/names.
  try {
    navigator.locks?.query().then(snapshot => {
      const matches = lock => lock.name === `lock:${storageKey}`;
      authDiagnostics.record('lock_snapshot', { heldLocks: snapshot.held.filter(matches).length, pendingLocks: snapshot.pending.filter(matches).length });
    }).catch(() => {});
  } catch { /* Lock inspection is optional, especially on mobile browsers. */ }
}

export function createAuthDiagnosticFetch({ origin, fetcher = (...args) => globalThis.fetch(...args), diagnostics = authDiagnostics, now = Date.now, slowMs = 12000 }) {
  let request = 0;
  return async (input, init) => {
    let operation;
    try {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.origin === origin && url.pathname.startsWith('/auth/v1/')) {
        const part = url.pathname.slice('/auth/v1/'.length).split('/')[0];
        operation = ENUMS.operation.includes(part) ? part : 'other_auth';
      }
    } catch { /* Do not change fetch behavior for unknown input types. */ }
    if (!operation) return fetcher(input, init);
    const started = now();
    const details = { operation, request: ++request, method: (init?.method || input?.method || 'GET').toUpperCase() };
    const log = (step, extra = {}) => { try { diagnostics.record(step, { ...details, elapsedMs: now() - started, ...extra }); } catch { /* Never fail a request due to logging. */ } };
    log('http_started');
    const timer = setTimeout(() => log('http_slow'), slowMs);
    try {
      const response = await fetcher(input, init);
      log('http_finished', { httpStatus: response.status });
      return response;
    } catch (error) {
      log('http_failed', authErrorDetails(error));
      throw error;
    } finally { clearTimeout(timer); }
  };
}
