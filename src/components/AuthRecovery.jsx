import { useState } from 'react';
import { LogIn, RefreshCw } from 'lucide-react';
import { SUPABASE_AUTH_STORAGE_KEY } from '../lib/supabaseClient';
import { clearLocalAuth } from '../services/authSession.mjs';
import { authDiagnostics } from '../services/authDiagnostics.mjs';
import AuthDiagnosticsActions from './AuthDiagnosticsActions';
import './AuthRecovery.css';

export default function AuthRecovery({ error }) {
  const [resetError, setResetError] = useState('');
  function resetLogin() {
    if (!window.confirm('이 기기의 Goodlife 로그인 정보만 초기화하고 다시 로그인할까요? 서버에 저장한 기록과 설정, 작성 중인 임시 내용은 삭제하지 않습니다.')) return;
    try {
      authDiagnostics.record('reset_started');
      clearLocalAuth(window.localStorage, SUPABASE_AUTH_STORAGE_KEY);
      authDiagnostics.record('reset_finished');
      window.location.reload();
    } catch {
      authDiagnostics.record('reset_failed', { errorKind: 'storage' });
      setResetError('브라우저에서 로그인 정보를 초기화하지 못했습니다. 비공개 창에서 접속하거나 브라우저의 사이트 저장 권한을 확인해 주세요.');
    }
  }
  return <main className="auth-page auth-recovery-page">
    <section className="auth-panel auth-recovery" aria-labelledby="auth-recovery-title">
      <p className="eyebrow">Goodlife Journal</p>
      <h1 id="auth-recovery-title">{error === 'AUTH_RESTORE_TIMEOUT' ? '로그인 확인이 지연되고 있어요' : '로그인 정보를 확인하지 못했어요'}</h1>
      <p role="alert">로그인 상태 확인을 마치지 못했습니다. 연결 지연이나 이전 로그인 상태를 확인해 주세요.</p>
      <p className="muted">인터넷 연결을 확인하고 다른 Goodlife 탭을 닫은 뒤 다시 시도해 주세요. 계속 멈춘다면 이 기기에서 다시 로그인할 수 있습니다.</p>
      <div className="auth-recovery-actions">
        <button type="button" className="primary-button" onClick={() => { authDiagnostics.record('retry_clicked'); window.location.reload(); }}><RefreshCw size={18} aria-hidden="true" />다시 확인</button>
        <button type="button" className="secondary-button" onClick={resetLogin}><LogIn size={18} aria-hidden="true" />이 기기에서 다시 로그인</button>
      </div>
      <p className="muted auth-recovery-note">로그인 초기화는 서버의 기록이나 설정을 삭제하지 않습니다.</p>
      {resetError && <p className="form-error" role="alert">{resetError}</p>}
      <AuthDiagnosticsActions />
    </section>
  </main>;
}
