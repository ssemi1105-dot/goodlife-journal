# Google 캘린더 연결과 동기화 · v0.3.13

**8단계에서 이미 연결했다면** Google Cloud 설정과 암호화 키를 그대로 유지한다. 현재 프로젝트에서 [9단계 SQL](../supabase/migrations/202612170002_google_calendar_sync.sql)을 적용하고 아래 3단계부터 진행한다. 기존 연결의 동기화는 기본적으로 꺼져 있다.

**v0.3.15부터** 함수 배포 전에 [롤체 SQL](../supabase/migrations/202612170004_tft_history.sql)도 적용한다. Google 동기화는 동의한 사용자의 날짜별 요약을 `tft_calendar_days`에서 읽는다. 이 뷰를 읽을 수 없으면 삭제로 오인하지 않도록 동기화가 중단된다. Riot 키는 Google 동기화에 필요하지 않다. [롤체 설정 및 해제 안내](TFT_SETUP.md)

두 사람이 각각 본인의 Goodlife 계정과 Google 계정을 사용한다. `calendar.app.created` 권한으로 Goodlife가 만든 본인 전용 보조 캘린더 하나만 관리한다. 기존 기본 캘린더, 친구의 기록과 다른 사용자의 캘린더는 조회하지 않는다.

## 1. Google Cloud에서 한 번 설정하기

1. 두 사람이 앱에 접속할 고정 HTTPS 주소를 정한다. 아래 예시의 `https://journal.example.com`을 실제 주소로 바꾼다. 두 기기 모두 같은 주소를 사용한다. 임시 미리보기 주소는 쓰지 않는다.
2. Goodlife 전용 Google Cloud 프로젝트에서 **Google Calendar API**를 사용 설정한다. Google Auth Platform의 **Branding**에 앱 이름, 지원 이메일과 담당자 정보를 입력한다.
3. 개인 Google 계정 두 개를 시험할 때는 **Audience → External → Testing**으로 설정하고 **Test users**에 두 Google 이메일을 등록한다. [Google 동의 화면 설정 안내](https://developers.google.com/workspace/guides/configure-oauth-consent)
4. **Data Access**에서 본인 확인용 `openid`, `email`과 캘린더용 `https://www.googleapis.com/auth/calendar.app.created`만 선택한다. 이메일은 `https://www.googleapis.com/auth/userinfo.email`로 표시될 수 있다. [Google Calendar 권한별 접근 범위](https://developers.google.com/workspace/calendar/api/auth)
5. **Clients**에서 [웹 애플리케이션용 OAuth 클라이언트](https://developers.google.com/workspace/guides/create-credentials)를 한 개 만든다. 승인된 리디렉션 URI에 `https://journal.example.com/google-calendar-callback.html`을 입력한다. 경로와 끝의 슬래시 유무까지 [정확히 일치해야 한다](https://developers.google.com/identity/protocols/oauth2/web-server). 기존 Supabase 로그인 설정은 그대로 둔다.
6. 클라이언트 ID와 보안 비밀번호를 안전하게 보관한다. 두 사용자가 같은 앱의 동의 화면을 사용하고 자신의 Google 계정으로 각각 승인한다.

**테스트 모드에서는 7일 후에 갱신 토큰이 만료된다.** 캘린더 권한을 요청하기 때문에 기본 프로필만 요청하는 앱의 예외에 해당하지 않는다. 시험 중에는 설정에서 **권한 재승인**을 누른다. 장기 운영 전에는 Google의 게시 및 검증 요건과 허용 사용자 범위를 다시 확인한다. 테스트 사용자 목록은 앱에 내장된 두 사람 전용 접근 제한이 아니다. [Google OAuth 토큰 만료 정책](https://developers.google.com/identity/protocols/oauth2#expiration)

## 2. Supabase에 연결 정보 보관하기

현재 웹앱이 사용하는 Supabase 프로젝트인지 확인한다. 새로 설정하는 경우 SQL Editor에서 [연결 테이블](../supabase/migrations/202612170001_google_calendar_connections.sql)과 [동기화 테이블](../supabase/migrations/202612170002_google_calendar_sync.sql)을 순서대로 적용한다. 두 SQL 모두 기존 `records`와 프로필 데이터를 변경하지 않는다. 브라우저에서는 이 테이블에 직접 접근할 수 없다.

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
5. 해제하면 연결 이메일과 인증 정보를 삭제하고 Google 권한 철회를 요청한다. 양쪽의 일정과 기록은 유지한다. 같은 계정으로 다시 연결할 때 중복 생성을 막기 위해 계정 조합의 해시, 캘린더 ID, 항목별 연결 ID와 동기화 상태·해시를 보관한다. 자동 철회에 실패하면 [Google 계정의 연결 관리](https://myaccount.google.com/connections)에서 Goodlife 권한을 해제한다.

## 5. 각자 동기화 시작하기

1. **설정 → 알림/연동 → Google 캘린더**에서 본인의 이메일과 전송 범위를 확인한 뒤 **동기화 시작**을 누른다. **연결됨**만 표시되는 상태에서는 전송하지 않는다. 처음 시작하면 날짜가 있는 과거 기록도 포함한다. 전용 캘린더를 다른 사람에게 공유하면 그 사람도 내용을 볼 수 있으므로 비공개로 유지한다.
2. Google 캘린더에서 일정을 만들 때 캘린더 선택란을 **Goodlife**로 지정한다. 하루 종일 일정과 시작·종료 시간이 있는 일반 개인 일정의 제목과 날짜·시간을 한국 시간 기준으로 동기화한다. 반복 일정, 참석자 초대, 잠긴 일정, 100자가 넘는 제목 등 앱에서 표현할 수 없는 일정은 건너뛴다.
3. 앱을 열어 두면 저장 후 약 1.2초 뒤, 화면 복귀·온라인 전환 시, 화면이 보이는 동안 5분마다 확인한다. 새 기기는 처음 캘린더나 연동 설정을 열어 활성 상태를 확인한다. 앱을 닫은 동안에는 다음 실행 때 반영한다. 달력에서 **동기화**를 누르면 즉시 확인한다. 한 번에 최대 30건을 처리하고 남은 분량은 이어서 동기화한다.
4. Google에서 개인 일정을 지우면 Goodlife 휴지통으로 이동한다. 복구는 **설정 → 내 데이터**에서 한다. 같은 항목을 양쪽에서 다르게 바꾸면 달력의 **변경 확인**을 눌러 두 버전을 비교한다. 삭제를 포함해 선택한 쪽의 내용으로 두 곳을 맞춘다. 선택 중 변경이 감지되면 다시 동기화한다.
5. **생활 기록**은 카테고리, 일부 짧은 명칭과 날짜만 구글로 보낸다. 병원진료, 월급, 투자 등은 분류만 표시한다. 금액·메모·사진 필드는 보내지 않는다. 제목에 직접 적은 민감한 정보는 노출될 수 있다. 월·연 단위 기록과 앱 자동 알림은 제외한다. Google에서 표시를 지우면 앱 원본은 유지하고, 내보내는 제목이나 날짜가 달라질 때 다시 표시한다. Google에서 바꾼 생활 기록의 제목·날짜는 다음 동기화에서 앱 기준으로 돌아간다.
6. **일시 정지**는 처리 중인 묶음이 끝난 뒤 적용된다. 재시작하면 연결된 항목을 이어서 확인한다. Google에서 캘린더 자체가 사라지면 기존 기록은 유지하고 중단한다. 올바른 계정인지 확인한 뒤 필요할 때만 **새 캘린더 만들기**를 누른다.

## 8단계에서 10단계로 배포할 때

1. 같은 Supabase 프로젝트의 기존 연결 테이블, 현재 함수 버전과 JWT 검증 여부를 확인한다. 8단계 함수 원본은 `2d1c0b3`의 `supabase/functions/google-calendar-connect`에 있다.
2. 동기화 마이그레이션 `202612170002`만 적용한다. 연결·대상·항목 테이블 3개의 RLS와 일반 사용자의 직접 접근 차단을 확인한다. `apply_google_calendar_event`는 서버 역할로만 호출할 수 있어야 한다. 첫 배포 직후 동기화가 켜진 계정과 생성된 대상 캘린더가 모두 0개인지 확인한다.
3. `google-calendar-connect`만 배포하고 JWT 검증, 운영 주소의 사전 요청(OPTIONS), 인증 없는 요청의 401 응답을 확인한다. 그다음 웹앱을 배포하고 첫 화면, 로그인 콜백과 설정의 버전 표시를 확인한다. 실제 계정에서 동기화를 켜거나 권한을 철회할 필요는 없다.

## 장애 대응

- 연결 만료는 같은 Google 계정으로 **권한 재승인**한다. 자동 동기화 중 일시적인 오류가 나면 화면이 열린 상태에서 15초, 30초, 60초 간격으로 재시도한다. 요청 한도 오류는 60초씩 기다린다. **지금 동기화**로 직접 다시 시도할 수도 있다. 작업 도중 서버가 중단된 경우 잠금이 풀리기까지 최대 2분이 걸린다.
- Google의 [조건부 변경](https://developers.google.com/workspace/calendar/api/guides/version-resources)과 Goodlife의 변경 시각을 확인한다. 항목 생성은 쓰기 전에 연결 ID를 예약한다. 최초 보조 캘린더 생성 직후 응답이 유실되면 재시도 시 빈 캘린더가 하나 더 생길 수 있다. 이름만으로 삭제하지 말고 어느 캘린더에 시험 일정이 나타나는지 확인한다.
- 배포 복구가 필요하면 각 계정에서 동기화를 일시 정지하고 진행 중인 작업이 끝났는지 확인한다. Vercel의 직전 정상 배포를 복원하고, 필요하면 8단계의 함수도 다시 배포한다. 웹앱 복원만으로 서버 함수는 바뀌지 않는다. 새 테이블, 항목별 연결 정보와 기존 암호화 키를 보존한다. 기존 사용자 데이터나 Google 일정을 일괄 삭제하지 않는다.

## 로컬 검증

- `npm test`로 Google 응답, 계정 분리, 일회용 승인 요청, 암호화와 철회, 날짜 변환, 양방향 반영, 충돌, 응답 유실과 재시도를 검사한다.
- `npm run test:security`로 임시 PostgreSQL 호환 DB에서 권한과 제약을 검사한다. 별도로 설치한 `@electric-sql/pglite`는 `PGLITE_PACKAGE`로 경로를 지정할 수 있다.
- `npm run build` 후 `node tests/google-calendar.browser.mjs`로 빌드된 앱과 콜백을, `node tests/calendar-sync.browser.mjs`로 동기화와 충돌 화면을 Edge에서 확인한다. Playwright 경로는 `PLAYWRIGHT_PACKAGE`로 지정할 수 있다. 테스트는 모의 Google 계정과 서버 응답을 사용한다.
