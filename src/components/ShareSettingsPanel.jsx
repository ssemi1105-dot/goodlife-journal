import { useState } from 'react';

function FriendRow({ friend, onRespond, disabled }) {
  const isIncoming = friend.direction === 'incoming' && friend.status === 'pending';
  const label = friend.displayName || friend.email || '사용자';

  return (
    <article className="friend-row">
      <div>
        <strong>{label}</strong>
        <span>{friend.email || friend.role || '프로필'}</span>
      </div>
      {isIncoming ? (
        <div className="friend-actions">
          <button type="button" className="secondary-button tiny" disabled={disabled} onClick={() => onRespond(friend.id, 'accepted')}>수락</button>
          <button type="button" className="ghost-button tiny" disabled={disabled} onClick={() => onRespond(friend.id, 'rejected')}>거절</button>
        </div>
      ) : (
        <small>{friend.status === 'accepted' ? '친구' : friend.direction === 'outgoing' ? '요청 보냄' : '대기 중'}</small>
      )}
    </article>
  );
}

export default function ShareSettingsPanel({ sharing, embedded = false }) {
  const [email, setEmail] = useState('');
  const busy = sharing.friendsLoading || sharing.friendSaving;

  async function submitFriendRequest(event) {
    event.preventDefault();
    const nextEmail = email.trim();
    if (!nextEmail || busy) return;
    try {
      await sharing.sendFriendRequest(nextEmail);
      setEmail('');
    } catch {
      // useSharing exposes a readable error message in this panel.
    }
  }

  async function respond(friendshipId, status) {
    try {
      await sharing.respondToFriendship(friendshipId, status);
    } catch {
      // The same panel reports failures for incoming and outgoing requests.
    }
  }

  const content = (
    <>
      <div className="settings-row strong-row compact-info-row">
        <div>
          <strong>영상 친구 비교</strong>
          <span>카테고리 설정에서 ‘영상시청’을 선택해 비교를 켤 수 있어요. 같은 작품을 본 친구와 서로 비교를 켜면 표시 이름, 평점, 시청 기간과 후기 또는 메모 앞 140자가 보입니다.</span>
        </div>
      </div>

      <form className="friend-request-form" onSubmit={submitFriendRequest}>
        <input
          value={email}
          disabled={sharing.friendSaving}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="친구 이메일"
          aria-label="친구 이메일"
          inputMode="email"
          autoComplete="off"
        />
        <button type="submit" className="primary-button compact" disabled={busy || !email.trim()}>
          요청
        </button>
      </form>

      {sharing.friendsLoading && <p className="muted" role="status">친구 목록을 불러오는 중입니다.</p>}
      {sharing.friendError && <div>
        <p className="form-error" role="alert">{sharing.friendError}</p>
        <button type="button" className="secondary-button compact" disabled={busy} onClick={sharing.reloadFriends}>친구 목록 다시 불러오기</button>
      </div>}

      <div className="friend-list">
        {sharing.friends.slice(0, 4).map((friend) => (
          <FriendRow key={friend.id} friend={friend} onRespond={respond} disabled={busy} />
        ))}
        {!busy && !sharing.friendError && sharing.friends.length === 0 && (
          <p className="empty-text compact-empty">아직 연결된 친구가 없습니다.</p>
        )}
      </div>
    </>
  );

  if (embedded) return <div className="share-settings-panel embedded-settings-content">{content}</div>;

  return (
    <section className="settings-panel share-settings-panel">
      <div className="section-title compact-section-title">
        <div>
          <p className="eyebrow">Sharing</p>
          <h2>친구/공유</h2>
        </div>
        <span>{sharing.shareError ? '확인 실패' : !sharing.shareReady ? '확인 중' : sharing.sharedCount ? '영상 비교 켜짐' : '영상 비교 꺼짐'}</span>
      </div>
      {content}
    </section>
  );
}
