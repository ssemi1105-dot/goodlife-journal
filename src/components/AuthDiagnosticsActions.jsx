import { useEffect, useState } from 'react';
import { Copy, Download, Trash2 } from 'lucide-react';
import { authDiagnostics, subscribeAuthDiagnostics } from '../services/authDiagnostics.mjs';
import './AuthDiagnosticsActions.css';

export default function AuthDiagnosticsActions() {
  const [snapshot, setSnapshot] = useState(() => authDiagnostics.report());
  const [message, setMessage] = useState('');
  useEffect(() => subscribeAuthDiagnostics(() => setSnapshot(authDiagnostics.report())), []);

  async function exportLog(download) {
    const report = authDiagnostics.report();
    setSnapshot(report);
    const text = JSON.stringify(report, null, 2);
    try {
      if (download) {
        const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `goodlife-login-diagnostics-${report.exportedAt.slice(0, 10)}.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setMessage('진단 파일을 준비했습니다.');
      } else {
        await navigator.clipboard.writeText(text);
        setMessage('진단 기록을 복사했습니다.');
      }
    } catch { setMessage(download ? '파일을 준비하지 못했습니다. 기록 복사를 이용해 주세요.' : '복사 권한이 없습니다. 파일 받기를 이용해 주세요.'); }
  }

  function clearLog() {
    if (!window.confirm('이 브라우저의 로그인 진단 기록만 지울까요? 로그인과 개인 기록은 유지됩니다.')) return;
    try {
      authDiagnostics.clear();
      setSnapshot(authDiagnostics.report());
      setMessage('진단 기록을 지웠습니다.');
    } catch { setMessage('브라우저 저장소에 접근할 수 없어 기록을 지우지 못했습니다.'); }
  }

  return <div className="auth-diagnostics-actions">
    <h3>로그인 진단 기록</h3>
    <p>{snapshot.events.length}건 · 이 브라우저에 최근 7일, 최대 80건 보관</p>
    <p>계정·비밀번호·토큰·개인 기록 내용은 포함하지 않으며, 서버로 자동 전송하지 않습니다.</p>
    {!snapshot.persistent && <p role="alert">브라우저 저장이 제한되어 있습니다. 이 창을 닫기 전에 진단 파일을 받아 주세요.</p>}
    <div className="auth-diagnostics-buttons">
      <button type="button" className="secondary-button compact" onClick={() => exportLog(true)}><Download size={16} aria-hidden="true" />파일 받기</button>
      <button type="button" className="secondary-button compact" onClick={() => exportLog(false)}><Copy size={16} aria-hidden="true" />기록 복사</button>
      <button type="button" className="icon-button" onClick={clearLog} aria-label="로그인 진단 기록 지우기" title="로그인 진단 기록 지우기"><Trash2 size={16} aria-hidden="true" /></button>
    </div>
    {message && <p role="status">{message}</p>}
  </div>;
}
