export const AUTH_RESTORE_TIMEOUT_MS = 12000;

// Keep auth callbacks synchronous. Profile queries run in a separate React effect.
export function observeAuthSession(auth, { onSession, onError, diagnose = () => {}, timeoutMs = AUTH_RESTORE_TIMEOUT_MS }) {
  let disposed = false, revision = 0, subscription;
  const started = Date.now();
  const log = (step, details = {}) => { try { diagnose(step, { ...details, elapsedMs: Date.now() - started }); } catch { /* Diagnostics cannot block login. */ } };
  const fail = (code, error) => {
    if (disposed || revision > 0) return;
    clearTimeout(timer);
    log(code === 'AUTH_RESTORE_TIMEOUT' ? 'restore_timeout' : 'restore_failed', { error });
    onError(code);
  };
  const receive = session => {
    if (disposed) return;
    revision++;
    clearTimeout(timer);
    log('session_ready', { hasSession: Boolean(session) });
    onSession(session || null);
  };
  log('restore_started');
  const timer = setTimeout(() => fail('AUTH_RESTORE_TIMEOUT'), timeoutMs);
  try {
    subscription = auth.onAuthStateChange((event, session) => {
      if (disposed) return;
      log('auth_event', { authEvent: event, hasSession: Boolean(session) });
      receive(session);
    }).data.subscription;
    Promise.resolve(auth.getSession()).then(({ data, error }) => {
      // A later SIGNED_IN/SIGNED_OUT event takes precedence over the initial snapshot.
      if (disposed || revision > 0) return;
      if (error) fail('AUTH_RESTORE_FAILED', error);
      else receive(data?.session);
    }).catch(error => fail('AUTH_RESTORE_FAILED', error));
  } catch (error) { fail('AUTH_RESTORE_FAILED', error); }
  return () => { disposed = true; clearTimeout(timer); subscription?.unsubscribe(); };
}

export function authStorageKey(url) {
  if (!url) return null;
  return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
}

// Only called after the user confirms recovery. Never clear settings, drafts or
// other projects, and never revoke sessions on the user's other devices.
export function clearLocalAuth(storage, key) {
  if (!key || !/^sb-[a-z0-9-]+-auth-token$/i.test(key)) throw new Error('로그인 저장 위치를 확인하지 못했습니다.');
  for (const suffix of ['', '-code-verifier', '-user']) storage.removeItem(`${key}${suffix}`);
}
