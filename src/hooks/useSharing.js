import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from '../lib/supabaseClient';

const DEFAULT_SHARE = { is_shared: false, allow_friend_compare: true };
const supportsSharing = categoryKey => categoryKey === 'video';

function shareErrorMessage(status, payload) {
  const message = payload?.error || payload?.message;
  const serverMessage = typeof message === 'string' ? message : '';
  if (status === 401) return '로그인이 만료되었습니다. 다시 로그인해 주세요.';
  if (status === 403) return '이 공유 작업을 할 권한이 없습니다.';
  if (status === 404) return serverMessage || '친구 정보를 찾지 못했습니다.';
  if (status >= 500) return '친구 정보를 처리하지 못했습니다. 잠시 후 다시 시도해주세요.';
  if (status === 0) return '친구 정보를 불러오지 못했습니다. 네트워크 연결을 확인해주세요.';
  return serverMessage || '친구 요청을 처리하지 못했습니다.';
}

async function callFriendFunction(scope, action, body = {}) {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token || sessionData.session.user?.id !== scope.account.userId || scope.controller.signal.aborted) {
    const error = new Error('로그인이 필요합니다.');
    error.status = 401;
    throw error;
  }

  const response = await fetch(`${SUPABASE_URL}/functions/v1/friend-actions`, {
    method: 'POST',
    signal: scope.controller.signal,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action, ...body }),
  });
  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const error = new Error(shareErrorMessage(response.status, payload));
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

export function useSharing(userId) {
  const account = useMemo(() => ({ userId }), [userId]);
  const active = useRef(null);
  const [shareState, setShareState] = useState({});
  const [friendState, setFriendState] = useState({});
  const share = shareState.account === account ? shareState : {};
  const friends = friendState.account === account ? friendState : { loading: Boolean(userId) };

  const reloadShareSettings = useCallback(async () => {
    const scope = active.current;
    if (!userId || scope?.account !== account || scope.shareSaving) return;
    const request = ++scope.shareRequest;
    scope.video = null;
    setShareState({ account });
    try {
      const { data, error } = await supabase.from('user_share_settings')
        .select('category_key, is_shared, allow_friend_compare')
        .eq('user_id', userId).eq('category_key', 'video');
      if (scope !== active.current || scope.shareRequest !== request) return;
      if (error || !Array.isArray(data)) throw new Error();
      const video = data.find(row => supportsSharing(row.category_key)) || DEFAULT_SHARE;
      if (typeof video.is_shared !== 'boolean' || typeof video.allow_friend_compare !== 'boolean') throw new Error();
      scope.video = { is_shared: video.is_shared, allow_friend_compare: video.allow_friend_compare };
      setShareState({ account, video: scope.video });
    } catch {
      if (scope === active.current && scope.shareRequest === request) {
        setShareState({ account, error: '영상 친구 비교 설정을 불러오지 못했습니다.' });
      }
    }
  }, [account, userId]);

  const reloadFriends = useCallback(async () => {
    const scope = active.current;
    if (!userId || scope?.account !== account || scope.friendSaving) return;
    const request = ++scope.friendRequest;
    setFriendState({ account, loading: true });
    try {
      const payload = await callFriendFunction(scope, 'list');
      if (scope !== active.current || scope.friendRequest !== request) return;
      if (!Array.isArray(payload?.friends)) throw new Error();
      setFriendState({ account, list: payload.friends });
    } catch (error) {
      if (scope === active.current && scope.friendRequest === request) {
        setFriendState({ account, error: shareErrorMessage(error.status || 0, error.payload) });
      }
    }
  }, [account, userId]);

  const reload = useCallback(() => Promise.all([reloadShareSettings(), reloadFriends()]), [reloadShareSettings, reloadFriends]);

  useEffect(() => {
    const controller = new AbortController();
    active.current = { account, controller, shareRequest: 0, friendRequest: 0 };
    reload();
    return () => {
      active.current = null;
      controller.abort();
    };
  }, [account, reload]);

  async function setCategoryShared(categoryKey, enabled) {
    const scope = active.current;
    if (!supportsSharing(categoryKey)) throw new Error('영상시청에서만 친구 비교를 지원합니다.');
    if (scope?.account !== account || !scope.video || scope.shareSaving || typeof enabled !== 'boolean') {
      throw new Error('영상 친구 비교 설정을 확인한 뒤 다시 시도해주세요.');
    }
    // Keep the confirmed value visible until the single comparison switch has saved both flags.
    scope.shareSaving = true;
    setShareState({ account, video: scope.video, saving: true });
    const video = { is_shared: enabled, allow_friend_compare: enabled };
    try {
      const { error } = await supabase.from('user_share_settings').upsert({
        user_id: userId, category_key: categoryKey, ...video, updated_at: new Date().toISOString(),
      });
      if (error) throw error;
      if (scope !== active.current) return;
      scope.video = video;
      setShareState({ account, video });
    } catch {
      if (scope !== active.current) return;
      // A lost response can mean the write committed. Read back before accepting another change.
      scope.video = null;
      const error = '영상 친구 비교 설정이 저장됐는지 확인하지 못했습니다. 다시 불러와 주세요.';
      setShareState({ account, error });
      throw new Error(error);
    } finally {
      scope.shareSaving = false;
    }
  }

  async function updateFriend(action, body) {
    const scope = active.current;
    if (!userId || scope?.account !== account || scope.friendSaving) return;
    scope.friendSaving = true;
    scope.friendRequest += 1;
    setFriendState(current => ({ ...current, loading: false, saving: true, error: '' }));
    try {
      const payload = await callFriendFunction(scope, action, body);
      if (!payload?.ok) throw new Error();
    } catch (error) {
      if (scope !== active.current) return;
      const message = shareErrorMessage(error.status || 0, error.payload);
      setFriendState(current => ({ ...current, saving: false, error: message }));
      throw new Error(message);
    } finally {
      scope.friendSaving = false;
    }
    if (scope === active.current) await reloadFriends();
  }

  const shareLoading = Boolean(userId && !share.video && !share.error);
  return {
    supportsSharing,
    shareSettings: share.video ? { video: share.video } : {},
    sharedCount: share.video ? Number(share.video.is_shared && share.video.allow_friend_compare) : null,
    shareReady: Boolean(share.video),
    shareLoading,
    shareSaving: Boolean(share.saving),
    shareError: share.error || '',
    friends: friends.list || [],
    friendsLoading: Boolean(friends.loading),
    friendSaving: Boolean(friends.saving),
    friendError: friends.error || '',
    loading: shareLoading || Boolean(friends.loading),
    reload,
    reloadShareSettings,
    reloadFriends,
    setCategoryShared,
    sendFriendRequest: email => updateFriend('send-request', { email }),
    respondToFriendship: (friendshipId, status) => updateFriend('respond', { friendshipId, status }),
  };
}
