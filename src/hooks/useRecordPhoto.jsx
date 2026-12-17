import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabaseClient';

const PhotoContext = createContext(null);
const SIGN_SECONDS = 3600;
const CACHE_LIMIT = 160;

export function isOwnedPhotoPath(userId, path) {
  return Boolean(userId) && typeof path === 'string' && path.startsWith(userId + '/') && !path.split('/').includes('..');
}

// Each upload gets a unique path. Share the URL across list, detail and edit views,
// but never across account sessions. No signed URL is attached to a record.
function createPhotoLoader(userId) {
  const cache = new Map();
  const inFlight = new Map();
  const pending = new Set();
  let timer;

  async function sign(paths) {
    const renewAt = Date.now() + (SIGN_SECONDS - 120) * 1000;
    const urls = new Map();
    try {
      const { data, error } = await supabase.storage.from('record-photos').createSignedUrls(paths, SIGN_SECONDS);
      if (!error) {
        for (const item of data || []) if (item.signedUrl) urls.set(item.path, item.signedUrl);
      }
    } catch {
      // Missing previews never block a record read, edit or export.
    }
    for (const path of paths) {
      const url = urls.get(path);
      const entry = url ? { url, renewAt } : null;
      const listeners = inFlight.get(path);
      inFlight.delete(path);
      if (!listeners.size) continue;
      if (entry) {
        cache.set(path, entry);
        if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
      }
      listeners.forEach(publish => publish(entry));
    }
  }

  function flush() {
    timer = null;
    const paths = [];
    for (const path of pending) {
      if (inFlight.get(path).size) paths.push(path);
      else inFlight.delete(path);
    }
    pending.clear();
    for (let i = 0; i < paths.length; i += 100) void sign(paths.slice(i, i + 100));
  }

  return function subscribe(path, publish) {
    if (!isOwnedPhotoPath(userId, path)) {
      publish(null);
      return;
    }
    const entry = cache.get(path);
    if (entry?.renewAt > Date.now()) {
      publish(entry);
      return;
    }
    cache.delete(path);
    if (!inFlight.has(path)) {
      inFlight.set(path, new Set());
      pending.add(path);
      timer ??= setTimeout(flush, 8);
    }
    const listeners = inFlight.get(path);
    listeners.add(publish);
    return () => listeners.delete(publish);
  };
}

export function RecordPhotoProvider({ userId, children }) {
  const subscribe = useMemo(() => createPhotoLoader(userId), [userId]);
  return <PhotoContext.Provider value={subscribe}>{children}</PhotoContext.Provider>;
}

export function useRecordPhoto(path, revision) {
  const subscribe = useContext(PhotoContext);
  const [node, ref] = useState(null);
  const [result, setResult] = useState(null);
  const current = result?.subscribe === subscribe && result.path === path && result.revision === revision;
  const failed = current && result.url === null;
  useEffect(() => {
    if (!subscribe || !node || !path || failed) return;
    let stop, timer, near = false, disposed = false;
    function load() {
      stop = subscribe(path, entry => {
        setResult({ subscribe, path, revision, url: entry?.url || null });
        // Refresh near expiry only while the thumbnail is still on screen.
        if (entry) timer = setTimeout(load, Math.max(1000, entry.renewAt - Date.now()));
      });
    }
    function leave() {
      near = false;
      stop?.();
      clearTimeout(timer);
    }
    if (typeof IntersectionObserver === 'undefined') {
      load();
      return leave;
    }
    const observer = new IntersectionObserver(entries => {
      if (disposed) return;
      if (entries.at(-1).isIntersecting) {
        if (!near) load();
        near = true;
      } else leave();
    }, { rootMargin: '240px 0px' });
    observer.observe(node);
    return () => { disposed = true; observer.disconnect(); leave(); };
  }, [subscribe, node, path, revision, failed]);

  return { ref: subscribe && path ? ref : undefined, url: current ? result.url : undefined };
}
