import { useCallback, useEffect, useRef, useState } from 'react';
import {
  calendarResult, disconnectCalendar, getCalendarStatus, pauseCalendar, startCalendarLink, syncCalendar,
} from '../services/googleCalendar';

const initial = {
  status: null, busy: '', pauseRequested: false, error: '', code: '', revoked: null, conflicts: [], skipped: 0, more: false,
};
const requiresAction = ['invalid_grant', 'missing_scope', 'account_mismatch', 'calendar_missing', 'unauthorized', 'connection_changed'];
const retryable = ['unavailable', 'google_error', 'sync_error', 'remote_conflict', 'remote_missing', 'busy', 'rate_limited'];
const visible = () => document.visibilityState !== 'hidden' && navigator.onLine !== false;

// Local storage is only a startup optimization. Only the server can enable
// sync, and each request rechecks the current Supabase session.
const marker = userId => 'goodlife.calendar.enabled.' + userId;
function remember(userId, enabled) {
  try {
    if (enabled) localStorage.setItem(marker(userId), '1');
    else localStorage.removeItem(marker(userId));
  } catch { /* The calendar and settings screens still check the server. */ }
}
function remembered(userId) {
  try { return localStorage.getItem(marker(userId)) === '1'; } catch { return false; }
}

// Journal remounts on account changes. Never allow a late response to update
// the next session, issue another batch or trigger a reload after unmount.
export function useCalendarSync({ userId, revision, onChanged, calendarOpen }) {
  const [state, setState] = useState(initial);
  const pending = useRef(null);
  const lastRevision = useRef(revision);
  const link = useRef(null);
  const attempts = useRef(0);
  const records = useRef({ onChanged, revision });
  useEffect(() => { records.current = { onChanged, revision }; }, [onChanged, revision]);
  const enabled = Boolean(state.status?.configured && state.status.connected && state.status.sync?.enabled === true);
  const blocked = requiresAction.includes(state.code);

  const run = useCallback(async (action, options = {}) => {
    if (!userId) return;
    const update = patch => setState(prev => ({ ...prev, ...patch }));
    if (pending.current) {
      if (action === 'pause' && pending.current.syncing) {
        pending.current.pause = true;
        pending.current.connectedAt = options.connectedAt;
        update({ pauseRequested: true });
      }
      return;
    }
    const request = { pause: action === 'pause', syncing: action === 'sync', connectedAt: options.connectedAt ?? link.current };
    pending.current = request;
    const active = () => pending.current === request;
    update({ busy: action, error: '', code: '', revoked: null });
    let reloadNeeded = false;
    const fail = err => {
      const code = err?.code || 'unavailable';
      if (code === 'sync_disabled' || code === 'connection_changed' || action === 'disconnect' || request.pause) {
        link.current = null;
        remember(userId, false);
        setState(initial);
      }
      update({ error: calendarResult(code).message, code, more: false });
    };
    try {
      if (action === 'link') {
        await startCalendarLink(userId, active);
        return; // Hold the lock until this page navigates away.
      }
      if (action === 'disconnect') {
        const { revoked } = await disconnectCalendar(userId, request.connectedAt);
        if (!active()) return;
        link.current = null;
        remember(userId, false);
        setState(prev => ({ ...initial, status: { configured: prev.status?.configured, connected: false }, revoked }));
      } else if (action === 'check') {
        const status = await getCalendarStatus(userId);
        if (!active()) return;
        link.current = request.connectedAt = status.connectedAt;
        request.syncing = Boolean(status.configured && status.connected && status.sync?.enabled === true);
        remember(userId, request.syncing);
        setState({ ...initial, status, busy: request.syncing ? 'sync' : '' });
      }
      if (request.syncing) {
        // Only the first batch carries activation or conflict consent. A local
        // edit after a scan starts schedules a follow-up even if it was busy.
        lastRevision.current = records.current.revision;
        const result = await syncCalendar(userId, { ...options, connectedAt: request.connectedAt });
        if (!active()) return;
        attempts.current = 0;
        const { lastSyncedAt, more, conflicts, skipped } = result;
        if (!request.pause) remember(userId, true);
        reloadNeeded = result.changed || options.reload || options.resolve || options.enable;
        setState(prev => ({
          ...prev, more, conflicts, skipped,
          status: { ...prev.status, sync: { enabled: true, lastSyncedAt } },
        }));
      }
    } catch (err) {
      if (!active()) return;
      // A failed HTTP response may follow successful changes on the server.
      reloadNeeded = request.syncing;
      if (!request.pause) fail(err);
    }
    if (active() && reloadNeeded) {
      try { await records.current.onChanged?.(); }
      catch { if (active() && !request.pause) fail({ code: 'sync_error' }); }
    }
    if (!active()) return;
    if (request.pause) {
      request.syncing = false;
      update({ busy: 'pause', pauseRequested: false });
      try {
        const sync = await pauseCalendar(userId, request.connectedAt);
        if (!active()) return;
        remember(userId, false);
        setState(prev => ({ ...initial, status: { ...prev.status, sync } }));
      } catch (err) {
        if (!active()) return;
        fail(err);
      }
    }
    pending.current = null;
    update({ busy: '' });
  }, [userId]);

  useEffect(() => {
    if (remembered(userId)) run('check');
    function refresh(event) {
      if (event.persisted) {
        pending.current = null;
        run('check');
      } else if (event.key === marker(userId)) run('check');
    }
    window.addEventListener('storage', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      pending.current = null;
      window.removeEventListener('storage', refresh);
      window.removeEventListener('pageshow', refresh);
    };
  }, [run, userId]);

  useEffect(() => {
    // Opening the calendar picks up activation on another device.
    if (calendarOpen && !enabled) run('check');
  }, [calendarOpen, run, enabled]);

  useEffect(() => {
    if (blocked) return;
    function refresh(event) {
      if (!visible()) return;
      if (enabled) run('sync', { reload: Boolean(event) });
      else if (remembered(userId)) run('check');
    }
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    const timer = setInterval(refresh, 5 * 60 * 1000);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [enabled, blocked, run, userId]);

  useEffect(() => {
    if (!enabled || blocked || state.busy) return;
    const retry = retryable.includes(state.code);
    if (!retry && revision === lastRevision.current && !state.more) return;
    if (retry && attempts.current >= 3) return; // periodic and user actions remain available
    const delay = state.code === 'rate_limited' ? 60000 : retry ? 15000 * 2 ** attempts.current : 1200;
    const timer = setTimeout(() => {
      if (pending.current || !visible()) return;
      if (retry) attempts.current++;
      run('sync', { reload: retry });
    }, delay);
    return () => clearTimeout(timer);
  }, [revision, enabled, blocked, state.busy, state.code, state.more, run]);

  return {
    ...state, run, enabled, lastSyncedAt: state.status?.sync?.lastSyncedAt,
    syncing: state.busy === 'sync', syncNow: () => run('sync', { reload: true }),
  };
}
