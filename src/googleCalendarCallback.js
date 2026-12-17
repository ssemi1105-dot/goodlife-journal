// Remove the provider response before loading any auth SDK or app code.
// Supabase's normal sign-in URL handling must never consume Google's code.
const params = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);

async function finish() {
  try {
    const { finishCalendarLink } = await import('./services/googleCalendar');
    await finishCalendarLink(params);
    location.replace('/');
  } catch (error) {
    document.getElementById('calendar-status').textContent = error.code === 'unauthorized'
      ? '연결을 시작한 Goodlife 계정으로 다시 로그인해주세요.'
      : '계정 연결을 확인할 수 없어요. 설정의 알림/연동에서 다시 확인해주세요.';
    document.querySelector('a').hidden = false;
  }
}
finish();
