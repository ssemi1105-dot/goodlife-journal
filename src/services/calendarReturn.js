// Only transient PKCE material and a one-time result code live in this tab.
// Neither the authorization code nor either Google token is persisted here.
export const PENDING = 'goodlife.calendar.pending';
export const RESULT = 'goodlife.calendar.result';
export const CALLBACK = '/google-calendar-callback.html';

export function takeCalendarResult(userId) {
  try {
    const raw = sessionStorage.getItem(RESULT);
    sessionStorage.removeItem(RESULT);
    const pending = JSON.parse(sessionStorage.getItem(PENDING));
    if (pending && (pending.userId !== userId || !(pending.expiresAt > Date.now()))) sessionStorage.removeItem(PENDING);
    const result = JSON.parse(raw);
    if (result?.userId === userId && result.expiresAt > Date.now() && typeof result.code === 'string') return result.code;
  } catch { /* Storage can be disabled. Normal login and calendar use are independent. */ }
  return null;
}
