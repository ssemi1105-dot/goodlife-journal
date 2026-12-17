import { useEffect, useState } from 'react';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from '../lib/supabaseClient';

function getReactionError(status) {
  if (status === 401) return '친구 반응을 보려면 다시 로그인해 주세요.';
  if (status === 403) return '친구 반응을 볼 권한이 없습니다.';
  return '친구 반응을 불러오지 못했습니다. 잠시 후 다시 시도해주세요.';
}

async function loadReactions(record, signal) {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (!token || !record.user_id || sessionData.session.user?.id !== record.user_id) {
    const error = new Error('로그인이 필요합니다.');
    error.status = 401;
    throw error;
  }

  const response = await fetch(`${SUPABASE_URL}/functions/v1/shared-video-reactions`, {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      tmdbId: record.data?.tmdbId || record.data?.title?.id || null,
      tmdbMediaType: record.data?.tmdbMediaType || record.data?.title?.mediaType || '',
      title: record.data?.tmdbTitle || record.data?.title?.title || record.title,
      recordId: record.id,
    }),
  });

  if (!response.ok) {
    const error = new Error(getReactionError(response.status));
    error.status = response.status;
    throw error;
  }
  const payload = await response.json();
  if (!Array.isArray(payload?.reactions)) throw new Error('친구 반응을 확인하지 못했습니다.');
  return payload;
}

export default function VideoFriendReactions({ record }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const state = result?.record === record && result?.attempt === attempt
    ? result
    : { loading: true, reactions: [] };

  useEffect(() => {
    if (!record || record.category_id !== 'video') return undefined;
    const controller = new AbortController();

    loadReactions(record, controller.signal)
      .then((payload) => {
        if (controller.signal.aborted) return;
        setResult({ record, attempt, reactions: payload.reactions, averageRating: Number(payload.averageRating) || 0 });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setResult({ record, attempt, error: getReactionError(error.status), reactions: [] });
      });

    return () => controller.abort();
  }, [record, attempt]);

  if (!record || record.category_id !== 'video') return null;

  return (
    <section className="friend-reactions">
      <div className="section-title compact-section-title">
        <div>
          <p className="eyebrow">Friends</p>
          <h3>친구들의 반응</h3>
        </div>
        {state.averageRating > 0 && <span>평균 {state.averageRating.toFixed(1)}</span>}
      </div>

      {state.loading && <p className="muted" role="status">친구 기록을 확인하는 중입니다.</p>}
      {state.error && <div>
        <p className="form-error" role="alert">{state.error}</p>
        <button type="button" className="secondary-button compact" onClick={() => setAttempt(value => value + 1)}>친구 반응 다시 불러오기</button>
      </div>}
      {!state.loading && !state.error && state.reactions.length === 0 && (
        <p className="empty-text compact-empty">이 작품에 대해 서로 비교를 켠 친구의 반응이 없어요.</p>
      )}

      <div className="reaction-list">
        {state.reactions.slice(0, 5).map((reaction) => (
          <article className="reaction-card" key={reaction.id}>
            <div>
              <strong>{reaction.displayName || '친구'}</strong>
              <span>{reaction.period || reaction.occurredOn || '날짜 없음'}</span>
            </div>
            <b>{Number(reaction.rating || 0).toFixed(1)}</b>
            {reaction.memo && <p>{reaction.memo}</p>}
          </article>
        ))}
      </div>
    </section>
  );
}
