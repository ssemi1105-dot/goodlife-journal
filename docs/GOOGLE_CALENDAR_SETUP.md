# Google 캘린더 계정 연결 · v0.3.11

**7단계 앱을 사용하는 동안에는 설정할 일이 없다.** 아래 절차는 8단계를 배포할 때 진행한다. 두 사람이 기존 Goodlife 계정으로 로그인하고 각자 Google 계정을 한 개씩 연결한다. 공동 일정은 만들지 않는다.

8단계에서는 연결, 재승인, 연결 해제만 지원한다. Google에 캘린더를 생성하거나 일정과 생활 기록을 읽고 쓰는 작업은 9단계부터 시작한다. 캘린더 권한은 Goodlife가 만든 전용 캘린더에만 사용한다. 이미 쓰던 기본 캘린더의 일정은 연동 범위에서 제외한다.

## 1. Google Cloud에서 한 번 설정하기

1. 두 사람이 앱에 접속할 고정 HTTPS 주소를 정한다. 아래 예시의 `https://journal.example.com`을 실제 주소로 바꾼다. 두 기기 모두 같은 주소를 사용한다. 임시 미리보기 주소는 쓰지 않는다.
2. Goodlife 전용 Google Cloud 프로젝트에서 **Google Calendar API**를 사용 설정한다. Google Auth Platform의 **Branding**에 앱 이름, 지원 이메일과 담당자 정보를 입력한다.
3. 개인 Google 계정 두 개를 시험할 때는 **Audience → External → Testing**으로 설정하고 **Test users**에 두 Google 이메일을 등록한다. [Google 동의 화면 설정 안내](https://developers.google.com/workspace/guides/configure-oauth-consent)
4. **Data Access**에서 본인 확인용 `openid`, `email`과 캘린더용 `https://www.googleapis.com/auth/calendar.app.created`만 선택한다. 이메일은 `https://www.googleapis.com/auth/userinfo.email`로 표시될 수 있다. [Google Calendar 권한별 접근 범위](https://developers.google.com/workspace/calendar/api/auth)
5. **Clients**에서 [웹 애플리케이션용 OAuth 클라이언트](https://developers.google.com/workspace/guides/create-credentials)를 한 개 만든다. 승인된 리디렉션 URI에 `https://journal.example.com/google-calendar-callback.html`을 입력한다. 경로와 끝의 슬래시 유무까지 [정확히 일치해야 한다](https://developers.google.com/identity/protocols/oauth2/web-server). 기존 Supabase 로그인 설정은 그대로 둔다.
6. 클라이언트 ID와 보안 비밀번호를 안전하게 보관한다. 두 사용자가 같은 앱의 동의 화면을 사용하고 자신의 Google 계정으로 각각 승인한다.

**테스트 모드에서는 7일 후에 갱신 토큰이 만료된다.** 캘린더 권한을 요청하기 때문에 기본 프로필만 요청하는 앱의 예외에 해당하지 않는다. 시험 중에는 설정에서 **권한 재승인**을 누른다. 장기 운영 전에는 Google의 게시 및 검증 요건과 허용 사용자 범위를 다시 확인한다. 테스트 사용자 목록은 앱에 내장된 두 사람 전용 접근 제한이 아니다. [Google OAuth 토큰 만료 정책](https://developers.google.com/identity/protocols/oauth2#expiration)

## 2. Supabase에 연결 정보 보관하기

현재 웹앱이 사용하는 Supabase 프로젝트인지 확인한다. SQL Editor에서 [Google 연결 테이블 추가 SQL](../supabase/migrations/202612170001_google_calendar_connections.sql)만 실행한다. 기존 `records`와 프로필 데이터는 건드리지 않는다. 새 테이블은 브라우저에서 직접 읽거나 쓸 수 없다.

[Edge Function Secrets](https://supabase.com/docs/guides/functions/secrets)에 다음 네 값을 등록한다. Vercel의 `VITE_` 변수, 웹앱의 `.env`, Git, 채팅에 비밀값을 넣지 않는다.

| 이름 | 입력값 |
| --- | --- |
| `GOOGLE_CALENDAR_APP_ORIGIN` | 예시 `https://journal.example.com`과 같은 앱 주소. 경로, 쿼리, 와일드카드 없이 한 개만 지정한다. |
| `GOOGLE_CALENDAR_CLIENT_ID` | 웹 OAuth 클라이언트 ID |
| `GOOGLE_CALENDAR_CLIENT_SECRET` | 같은 클라이언트의 보안 비밀번호 |
| `GOOGLE_CALENDAR_ENCRYPTION_KEY` | 무작위 32바이트를 표준 Base64로 인코딩한 값 |

암호화 키는 개인 PC의 PowerShell에서 처음 한 번만 생성한다. 출력값은 안전한 비밀 저장소에 백업한다. 키가 바뀌면 이전에 저장한 갱신 토큰을 복호화할 수 없으므로 재배포할 때 기존 키를 유지한다.

```powershell
$key = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
  $rng.GetBytes($key)
  [Convert]::ToBase64String($key)
} finally {
  $rng.Dispose()
  [Array]::Clear($key, 0, $key.Length)
}
```

함수는 Supabase가 제공하는 `SUPABASE_URL`과 `SUPABASE_SERVICE_ROLE_KEY`도 사용한다. 서버는 로그인한 사용자 ID를 확인한 뒤 Google의 고유 계정 ID, 인증된 이메일, 승인 범위, 연결 시각과 암호화된 갱신 토큰을 저장한다. 갱신 토큰은 두 계정의 고유 ID를 함께 검증하는 AES-GCM으로 보호한다. Google 토큰은 웹앱, 생활 기록, JSON 백업으로 반환하지 않는다.

## 3. 서버 함수와 웹앱 배포하기

Supabase CLI 로그인 후 저장소 루트에서 `YOUR_PROJECT_REF`를 대상 프로젝트 참조값으로 바꿔 [함수 하나를 배포한다](https://supabase.com/docs/guides/functions/deploy). [JWT 검증은 기본값으로 유지한다](https://supabase.com/docs/guides/functions/auth).

```powershell
supabase functions deploy google-calendar-connect --project-ref YOUR_PROJECT_REF
```

웹앱은 별도로 빌드하고 Vercel에 배포한다. 빌드 결과에 `index.html`과 `google-calendar-callback.html`이 모두 있어야 한다. 콜백 경로를 앱의 첫 화면으로 일괄 리다이렉트하지 않는다. 승인 코드가 포함된 주소를 캡처하거나 분석 도구에 기록하지 않는다.

## 4. 각 기기에서 확인하기

1. Goodlife에 로그인해 **설정 → 알림/연동 → Google 캘린더**를 연다. **준비 중**이면 함수와 비밀값, SQL 적용 여부를 확인한다. **확인 필요**이면 접속 주소, 네트워크와 배포된 함수를 확인한다.
2. **Google 계정 연결**을 누른 뒤 승인을 취소해 본다. Goodlife 로그인과 생활 기록이 유지되는지 확인한다. 다시 시작한 뒤 같은 탭에서 10분 안에 승인한다. 도중에 계정을 바꾸거나 탭을 닫았다면 설정에서 다시 시작한다.
3. 설정으로 돌아왔을 때 본인 이메일과 **연결됨**이 보이는지 확인한다. 다른 기기에서는 상대방의 Goodlife 계정에 상대방의 Google 계정을 연결한다. 같은 Google 계정은 동시에 두 Goodlife 사용자에게 연결할 수 없다.
4. **권한 재승인**은 같은 Google 계정으로 진행한다. 취소하거나 다른 계정을 선택해도 기존 연결은 유지된다. Google 계정을 교체하려면 먼저 **연결 해제**를 누른다.
5. 해제하면 해당 사용자의 연결 정보가 삭제되고 Google 권한 철회를 요청한다. 다른 사람의 연결과 Goodlife 기록은 그대로 남는다. 자동 철회에 실패하면 해당 사용자가 [Google 계정의 연결 관리](https://myaccount.google.com/connections)에서 Goodlife 권한을 직접 해제한다.

**연결됨**은 서버에 연결 정보가 저장됐다는 뜻이다. Google에서 직접 철회한 권한이나 만료된 토큰을 실시간으로 검사하지 않는다. 실제 일정 전송 시의 만료 감지와 재시도는 9단계에서 다룬다.

## 로컬 검증

- `npm test`로 Google 응답, 계정 분리, 일회용 승인 요청, 암호화와 철회 동작을 검사한다.
- `npm run test:security`로 임시 PostgreSQL 호환 DB에서 권한과 제약을 검사한다. 별도로 설치한 `@electric-sql/pglite`는 `PGLITE_PACKAGE`로 경로를 지정할 수 있다.
- `npm run build` 후 `node tests/google-calendar.browser.mjs`로 빌드된 앱과 콜백을 Edge에서 확인한다. Playwright 경로는 `PLAYWRIGHT_PACKAGE`로 지정할 수 있다. 테스트는 모의 Google 계정과 서버 응답을 사용하며 실제 기기에서의 승인은 위 배포 후 절차로 확인한다.
