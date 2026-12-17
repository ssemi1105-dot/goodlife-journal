import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabaseClient';
import { DEFAULT_FINANCE_MODES, getDefaultCategoryOrder } from '../data/categoryDefinitions';

const DEFAULT_REMINDER_SETTINGS = {
  salary: { enabled: false, day: '' },
  savings: { enabled: false, day: '' },
  subscription: { enabled: false, day: '' },
  dismissed: {},
};

const DEFAULT_SETTINGS = {
  category_order: getDefaultCategoryOrder(),
  hidden_categories: [],
  favorite_categories: [],
  finance_modes: DEFAULT_FINANCE_MODES,
  sort_by_record_count: true,
  reminder_settings: DEFAULT_REMINDER_SETTINGS,
};

function normalizeReminderSettings(value = {}) {
  return {
    salary: { ...DEFAULT_REMINDER_SETTINGS.salary, ...(value.salary || {}) },
    savings: { ...DEFAULT_REMINDER_SETTINGS.savings, ...(value.savings || {}) },
    subscription: { ...DEFAULT_REMINDER_SETTINGS.subscription, ...(value.subscription || {}) },
    dismissed: value.dismissed || {},
  };
}

// The database stores these preferences inside finance_modes. Keep both representations in sync.
function normalizeSettings(next) {
  const modes = next.finance_modes || {};
  const favorites = next.favorite_categories ?? modes.__favorite_categories;
  const financeModes = {
    ...DEFAULT_FINANCE_MODES,
    ...modes,
    __sort_by_record_count: next.sort_by_record_count ?? modes.__sort_by_record_count ?? DEFAULT_SETTINGS.sort_by_record_count,
    __reminder_settings: normalizeReminderSettings(next.reminder_settings ?? modes.__reminder_settings ?? {}),
    __favorite_categories: Array.isArray(favorites) ? favorites : [],
  };
  return {
    category_order: Array.isArray(next.category_order) && next.category_order.length ? next.category_order : DEFAULT_SETTINGS.category_order,
    hidden_categories: Array.isArray(next.hidden_categories) ? next.hidden_categories : [],
    favorite_categories: financeModes.__favorite_categories,
    finance_modes: financeModes,
    sort_by_record_count: financeModes.__sort_by_record_count,
    reminder_settings: financeModes.__reminder_settings,
  };
}

const INITIAL_STATE = { settings: DEFAULT_SETTINGS, loading: false, error: '', saving: false, saveError: '' };

function sessionChanged() {
  return Object.assign(new Error('로그인 정보가 변경되었습니다.'), { code: 'SETTINGS_SESSION_CHANGED' });
}

export function useAppSettings(userId) {
  const account = useMemo(() => ({ userId }), [userId]);
  const active = useRef(null);
  const [state, setState] = useState(INITIAL_STATE);

  const load = useCallback(async () => {
    const session = active.current;
    if (!userId || session?.account !== account) return;
    const request = ++session.request;
    const isCurrent = () => session === active.current && request === session.request;
    session.ready = false;
    setState(previous => ({
      ...(previous.account === account ? previous : INITIAL_STATE),
      account, loading: true, error: '', saveError: '',
    }));
    await session.tail;
    if (!isCurrent()) return;
    try {
      const { data, error } = await supabase.from('app_settings').select('*').eq('user_id', userId).maybeSingle();
      if (!isCurrent()) return;
      if (error || (data?.user_id && data.user_id !== userId)) throw new Error('설정 조회 실패');
      const settings = normalizeSettings(data || {});
      session.draft = settings;
      session.committed = settings;
      session.ready = true;
      setState({ ...INITIAL_STATE, account, settings });
    } catch {
      if (isCurrent()) setState({
        ...INITIAL_STATE, account, settings: session.committed,
        error: '설정을 불러오지 못했습니다. 다시 시도해주세요.',
      });
    }
  }, [account, userId]);

  useEffect(() => {
    if (!userId) {
      setState(INITIAL_STATE);
      return;
    }
    active.current = {
      account, request: 0, ready: false, tail: Promise.resolve(),
      draft: DEFAULT_SETTINGS, committed: DEFAULT_SETTINGS,
    };
    load();
    return () => { active.current = null; };
  }, [account, load, userId]);

  async function saveSettings(update) {
    const session = active.current;
    if (!userId || session?.account !== account) throw sessionChanged();
    if (!session.ready) throw new Error('설정을 불러온 다음 다시 시도해주세요.');
    const changes = typeof update === 'function' ? update(session.draft) : update;
    const next = normalizeSettings({ ...session.draft, ...changes });
    session.draft = next;
    setState(previous => ({ ...previous, settings: next, saving: true, saveError: '' }));

    // Send snapshots in input order. Only the newest snapshot can replace the displayed draft.
    const write = session.tail.then(async () => {
      if (session !== active.current) throw sessionChanged();
      try {
        const { error } = await supabase.from('app_settings').upsert({
          user_id: userId,
          category_order: next.category_order,
          hidden_categories: next.hidden_categories,
          finance_modes: next.finance_modes,
          updated_at: new Date().toISOString(),
        });
        if (error) throw error;
      } catch (error) {
        if (session !== active.current) throw sessionChanged();
        if (session.draft === next) {
          const restored = session.committed;
          session.draft = restored;
          setState(previous => ({
            ...previous, settings: restored, saving: false,
            saveError: '저장에 실패해 마지막으로 저장된 설정으로 되돌렸습니다. 다시 시도해주세요.',
          }));
        }
        throw error;
      }
      if (session !== active.current) throw sessionChanged();
      session.committed = next;
      if (session.draft === next) setState(previous => ({ ...previous, saving: false }));
    });
    // A failed request rejects its own caller but must not block subsequent writes.
    session.tail = write.catch(() => {});
    return write;
  }

  const visible = state.account === account ? state : { ...INITIAL_STATE, loading: Boolean(userId) };
  return {
    settings: visible.settings, loading: visible.loading, error: visible.error,
    saving: visible.saving, saveError: visible.saveError, saveSettings, reloadSettings: load,
  };
}
