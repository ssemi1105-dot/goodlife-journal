import { useEffect, useMemo, useRef, useState } from 'react';
import { draftFields, draftKey, loadDraft, replaceDraft } from '../services/recordDrafts';

export function useRecordDraft(userId, category, record, initialData) {
  const key = draftKey(userId, category.id, record, initialData);
  const version = record?.updated_at ?? null;
  const session = useMemo(() => ({ revision: null, ready: false }), [key, version]);
  const [state, setState] = useState({});
  const current = state.session === session ? state : {};
  const active = useRef(null);

  function update(status, pending = null) {
    if (active.current === session) setState({ session, status, pending });
  }

  function unavailable() {
    session.ready = false;
    update('unavailable');
  }

  function write(next) {
    const previous = session.revision;
    session.revision = next?.revision ?? null;
    replaceDraft(key, previous, next).then(() => {
      if (session.ready && !session.timer && session.revision === next?.revision) update('saved');
    }).catch(unavailable);
  }

  function flush() {
    clearTimeout(session.timer);
    session.timer = null;
    if (!session.pending || !session.ready) return;
    const { form, draftId, receiptBatch } = session.pending;
    session.pending = null;
    write({
      revision: crypto.randomUUID(), updatedAt: Date.now(), version, draftId,
      fields: draftFields(category, form, initialData), receiptBatch,
    });
  }

  useEffect(() => {
    if (!key) return;
    active.current = session;
    let cancelled = false;
    loadDraft(key).then(draft => {
      if (cancelled) return;
      session.revision = draft?.revision ?? null;
      session.ready = !draft;
      update(draft ? 'pending' : 'empty', draft);
    }).catch(() => { if (!cancelled) unavailable(); });

    function onHidden() {
      if (document.hidden) flush();
    }
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flush);
    return () => {
      cancelled = true;
      active.current = null;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [session]);

  function remember(form, draftId, receiptBatch, immediate = false) {
    if (!session.ready) return;
    session.pending = { form, draftId, receiptBatch };
    clearTimeout(session.timer);
    update('writing');
    if (immediate) flush();
    else session.timer = setTimeout(flush, 250);
  }

  function clear() {
    clearTimeout(session.timer);
    session.timer = null;
    session.pending = null;
    if (session.revision && session.ready) write(null);
    session.ready = false;
    update('empty');
  }

  async function resume() {
    update('checking', current.pending);
    try {
      const latest = await loadDraft(key);
      if (active.current !== session) return false;
      if (latest?.revision !== current.pending.revision) {
        // Another tab saved, discarded or replaced the prompt that was on screen.
        session.revision = latest?.revision ?? null;
        session.ready = !latest;
        update(latest ? 'pending' : 'empty', latest);
        return false;
      }
      session.ready = true;
      update('saved');
      return true;
    } catch {
      unavailable();
      return false;
    }
  }

  async function discard() {
    update('deleting', current.pending);
    try {
      await replaceDraft(key, session.revision, null);
      session.revision = null;
      session.ready = true;
      update('empty');
    } catch {
      unavailable();
    }
  }

  return {
    status: current.status,
    blocked: Boolean(key && (!current.status || current.pending)),
    pending: current.pending,
    stale: Boolean(record && (!version || current.pending?.version !== version)),
    resume, discard, remember, flush, clear,
  };
}
