import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { DEFAULT_WEATHER_LOCATION, fetchWeatherForDate, getWeatherTargetDate, isWeatherEnabledCategory, isValidWeatherCode } from '../services/weatherClient';
import { fetchAllRecords, isTrashed, moveToTrash, persistRecord, removeRecord, restoreFromTrash } from '../services/recordStorage';
import { persistWorkoutImport } from '../services/workoutImportStorage';
import { newestRecordsFirst } from '../utils/recordUtils';
import { isPersonalEvent } from '../utils/personalEvents';

function deriveWeatherColumns(formData = {}) {
  const weather = formData.weather || {};
  const valid = isValidWeatherCode(weather.weatherCode);
  const number = (value) => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  return {
    weather_code: valid ? Number(weather.weatherCode) : null,
    weather_label: valid ? weather.weatherLabel || null : null,
    temperature_max: valid ? number(weather.temperatureMax) : null,
    temperature_min: valid ? number(weather.temperatureMin) : null,
    weather_location: weather.locationName || null,
    weather_latitude: number(weather.latitude),
    weather_longitude: number(weather.longitude),
    weather_fetched_at: valid ? weather.fetchedAt || null : null,
  };
}

function sortRecords(records) {
  return [...records].sort(newestRecordsFirst);
}

export function useRecords(userId) {
  // A second sign-in to the same account must not revive requests from its previous session.
  const account = useMemo(() => ({ userId }), [userId]);
  const [state, setState] = useState({ account: null, records: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Only local writes wake the sync worker. Reloading after a Google pull must
  // never cause a new round trip by itself.
  const [localRevision, setLocalRevision] = useState(0);
  const activeAccount = useRef(account);
  const pendingLoad = useRef(null);
  const ready = state.account === account && Boolean(state.complete);
  const { records, events, trash } = useMemo(() => {
    const rows = state.account === account ? state.records : [];
    return {
      records: rows.filter(row => !isTrashed(row) && !isPersonalEvent(row)),
      events: rows.filter(isPersonalEvent),
      trash: rows.filter(isTrashed).sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)),
    };
  }, [account, state]);

  const loadRecords = useCallback(async () => {
    if (activeAccount.current !== account) return;
    if (!userId) {
      setState({ account, records: [] });
      setLoading(false);
      setError('');
      return;
    }
    // Track only successful writes made while this particular snapshot is in flight.
    const changes = new Map();
    pendingLoad.current = changes;
    setLoading(true);
    setError('');
    function merge(data) {
      if (!changes.size) return data;
      const merged = data.filter(record => !changes.has(record.id));
      for (const record of changes.values()) {
        if (record) merged.push(record);
      }
      return sortRecords(merged);
    }
    try {
      // Show recent records promptly. A reload keeps the last complete snapshot
      // until all pages have arrived. Financial totals never use the preview.
      const data = await fetchAllRecords(supabase, userId, {
        isCurrent: () => pendingLoad.current === changes,
        onFirstPage: account.loaded ? undefined : first => {
          setState({ account, records: merge(first), complete: false });
        },
      });
      if (pendingLoad.current !== changes) return;
      account.loaded = true;
      setState({ account, records: merge(data), complete: true });
    } catch (err) {
      if (pendingLoad.current === changes) setError(err.message || '기록을 불러오지 못했습니다.');
    } finally {
      if (pendingLoad.current === changes) {
        pendingLoad.current = null;
        setLoading(false);
      }
    }
  }, [account, userId]);

  useEffect(() => {
    activeAccount.current = account;
    loadRecords();
    return () => {
      activeAccount.current = null;
      pendingLoad.current = null;
    };
  }, [account, loadRecords]);

  function patchState(record, removed = false) {
    if (activeAccount.current !== account || record.user_id !== userId) return;
    pendingLoad.current?.set(record.id, removed ? null : record);
    setLocalRevision(current => current + 1);
    setState((current) => ({ account, complete: current.account === account && current.complete, records: sortRecords([
      ...(removed ? [] : [record]),
      ...(current.account === account ? current.records : []).filter((item) => item.id !== record.id),
    ]) }));
  }

  // Keep record snapshots free of signed URLs. Mounted thumbnails subscribe to
  // the per-session photo cache independently of loading or saving these rows.
  function applySavedRecord(record) {
    if (activeAccount.current !== account || record.user_id !== userId) return;
    patchState(record);
    return record;
  }

  async function writeRecord(operation) {
    if (!userId || activeAccount.current !== account) throw new Error('로그인 후 다시 시도해주세요.');
    try {
      return await operation();
    } catch (err) {
      if (err.code === 'RECORD_CONFLICT') void loadRecords();
      throw err;
    }
  }

  async function saveRecord(categoryId, formData, existingRecord = null, draftId = null) {
    const weatherColumns = formData.weather !== undefined || !existingRecord ? deriveWeatherColumns(formData) : {};
    const data = await writeRecord(() => persistRecord(supabase, { userId, recordId: existingRecord?.id || draftId || crypto.randomUUID(),
      categoryId, formData, existingRecord, weatherColumns }));
    return applySavedRecord(data);
  }

  async function deleteRecord(record) {
    const moved = await writeRecord(() => moveToTrash(supabase, userId, record));
    patchState(moved);
  }

  async function recoverRecord(record) {
    const activeRows = await exportRecords();
    const restored = await writeRecord(() => restoreFromTrash(supabase, userId, record, activeRows));
    return applySavedRecord(restored);
  }

  async function purgeRecord(record) {
    await writeRecord(() => removeRecord(supabase, userId, record));
    patchState(record, true);
  }

  async function importWorkout(summary) {
    if (!userId || activeAccount.current !== account) throw new Error('로그인 후 다시 시도해주세요.');
    const result = await persistWorkoutImport(supabase, userId, summary);
    if (activeAccount.current !== account) throw new Error('사용자가 변경되었습니다. 다시 로그인해주세요.');
    patchState(result.record);
    return result;
  }

  async function snapshot() {
    if (!userId || activeAccount.current !== account) throw new Error('다시 로그인해주세요.');
    const data = await fetchAllRecords(supabase, userId, { isCurrent: () => activeAccount.current === account });
    if (activeAccount.current !== account) throw new Error('사용자가 변경되었습니다. 다시 시도해주세요.');
    return data;
  }

  async function exportRecords() {
    return (await snapshot()).filter(row => !isTrashed(row));
  }

  async function previewBackup(payload) {
    const { prepareBackup } = await import('../services/backupRestore');
    return prepareBackup(payload, userId, await snapshot());
  }

  async function importBackup(plan) {
    const { restoreBackup } = await import('../services/backupRestore');
    const fresh = await snapshot();
    try {
      return await restoreBackup(supabase, userId, plan, fresh, () => activeAccount.current === account, snapshot);
    } finally {
      // A timed-out insert may have committed. Reconcile before a retry.
      await loadRecords();
      if (activeAccount.current === account) setLocalRevision(current => current + 1);
    }
  }

  async function backfillMissingWeather(onProgress) {
    if (!userId) return { total: 0, updated: 0, failed: 0 };
    const candidates = records.filter((record) => isWeatherEnabledCategory(record.category_id)
      && !isValidWeatherCode(record.weather_code)
      && getWeatherTargetDate(record.category_id, { ...record.data, date: record.data?.date || record.occurred_on }));
    let updated = 0;
    let failed = 0;
    onProgress?.({ total: candidates.length, done: 0, updated, failed });
    for (const record of candidates) {
      if (activeAccount.current !== account) break;
      const date = getWeatherTargetDate(record.category_id, { ...record.data, date: record.data?.date || record.occurred_on });
      const oldDefault = record.weather_location === DEFAULT_WEATHER_LOCATION.name && Number(record.weather_latitude) === 37.5 && Number(record.weather_longitude) === 127;
      try {
        const weather = await fetchWeatherForDate({ date,
          latitude: oldDefault ? DEFAULT_WEATHER_LOCATION.latitude : record.weather_latitude ?? DEFAULT_WEATHER_LOCATION.latitude,
          longitude: oldDefault ? DEFAULT_WEATHER_LOCATION.longitude : record.weather_longitude ?? DEFAULT_WEATHER_LOCATION.longitude,
          locationName: record.weather_location || DEFAULT_WEATHER_LOCATION.name });
        if (!weather) throw new Error('날씨 정보가 없습니다.');
        if (activeAccount.current !== account) break;
        let query = supabase.from('records').update({ ...deriveWeatherColumns({ weather }), updated_at: new Date().toISOString() })
          .eq('id', record.id).eq('user_id', userId);
        if (record.updated_at) query = query.eq('updated_at', record.updated_at);
        const { data, error: updateError } = await query.select().single();
        if (updateError) throw updateError;
        await applySavedRecord(data);
        updated += 1;
      } catch (err) {
        console.warn('[weather] backfill failed:', record.id, err.message);
        failed += 1;
      }
      onProgress?.({ total: candidates.length, done: updated + failed, updated, failed });
    }
    return { total: candidates.length, updated, failed };
  }

  const recovery = { trash, recoverRecord, purgeRecord, previewBackup, importBackup };
  return { records, events, recovery, localRevision, ready, loading, error, saveRecord, deleteRecord, importWorkout, exportRecords, reloadRecords: loadRecords, backfillMissingWeather };
}
