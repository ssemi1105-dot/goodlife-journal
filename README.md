# Goodlife Journal

모바일 사용을 우선으로 만든 React + Vite + Supabase 기반 개인 기록 웹앱입니다. 기록, 설정, 사진은 로그인한 사용자별로 분리됩니다.

## 주요 기능

- 이메일 회원가입과 로그인, 사용자별 기록 및 설정 분리
- 26개 카테고리와 카테고리별 입력 폼
- 생활 기록과 개인 일정을 함께 보는 캘린더
- [Google 전용 캘린더](docs/GOOGLE_CALENDAR_SETUP.md)에 개인 일정을 양방향으로 동기화하고, 날짜가 있는 생활 기록을 표시합니다. 사용자별로 설정에서 시작하거나 일시 정지할 수 있습니다.
- [Muse 개인 API](docs/MUSE_API.md)로 본인의 생활 기록을 검색하고 통계를 보거나 기록을 작성·수정합니다. **설정 → 알림/연동 → Muse API 토큰 → 관리**에서 권한과 만료일을 정하고 토큰을 폐기할 수 있습니다.
- 지출/수입 집계, 검색과 필터, 카테고리 표시 및 집계 설정
- 0.5점 단위 별점, 사진 압축 업로드와 비공개 Storage
- TMDB 작품 검색, 한국투자 현재가 조회, 쇼핑 영수증 OCR
- 날짜별 날씨 저장, 월급/적금/구독 등록 알림
- 친구 연결, 카테고리 공유 설정, 영상시청 친구 반응 비교
- 관리자 전용 회원 목록

핵심 기록 기능은 AI API나 GPT 토큰 없이 동작합니다. 쇼핑 영수증 OCR만 선택적으로 Anthropic API를 사용하며, API 키는 Supabase Edge Function secret에만 저장합니다.

## 로컬 실행

```powershell
cd C:\Users\ssemi\Documents\Goodlife\goodlife-journal
npm install
Copy-Item .env.example .env
npm run dev
```

`.env`에는 공개 가능한 Supabase 프로젝트 URL과 anon key만 넣습니다.

```env
VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key
```

`VITE_`로 시작하는 값은 브라우저에 노출됩니다. `SUPABASE_SERVICE_ROLE_KEY`, TMDB 키, KIS APP SECRET, Anthropic 키는 절대 `.env`나 프론트 코드에 넣지 마세요.

## Supabase 설정

새 프로젝트는 SQL Editor에서 `supabase/schema.sql`을 실행합니다. 기존 프로젝트는 `supabase/migrations`의 미적용 파일만 날짜순으로 적용합니다.

현재 Edge Functions:

- `tmdb-search`: 영상 작품 검색
- `kis-proxy`: 한국투자 종목 검색 및 현재가 조회
- `receipt-ocr`: 쇼핑 영수증 OCR
- `admin-list-users`: 관리자 회원 목록
- `muse-api`는 개인 토큰을 검증하고 본인 기록만 처리합니다. [환경 설정과 배포 순서](docs/MUSE_API.md#배포와-복구)를 확인하세요.
- `friend-actions`: 친구 요청과 수락/거절
- `shared-video-reactions`: 친구의 영상시청 반응 조회
- `google-calendar-connect`는 Google 계정 연결, 재승인, 해제와 일정 동기화를 처리합니다. [연결과 동기화용 SQL](docs/GOOGLE_CALENDAR_SETUP.md)을 순서대로 적용한 후 이 함수를 별도로 배포합니다.

필요한 사용자 설정 secret:

```powershell
supabase secrets set TMDB_API_KEY=your-key
supabase secrets set KIS_APP_KEY=your-key KIS_APP_SECRET=your-secret KIS_BASE_URL=https://openapi.koreainvestment.com:9443
supabase secrets set ANTHROPIC_API_KEY=your-key
```

`SUPABASE_URL`과 `SUPABASE_SERVICE_ROLE_KEY`는 Supabase Edge Function 환경에서 제공되는 서버 전용 값입니다. Functions는 JWT 검증을 끄지 않은 기본 설정으로 배포합니다.

```powershell
supabase functions deploy tmdb-search
supabase functions deploy kis-proxy
supabase functions deploy receipt-ocr
supabase functions deploy admin-list-users
supabase functions deploy friend-actions
supabase functions deploy shared-video-reactions
```

## 배포 전 확인

```powershell
npm run build
git status
```

Vercel에는 `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`만 설정합니다. 서버 비밀키는 Supabase에만 둡니다.

업그레이드 전 백업, 마이그레이션, 배포 확인 순서는 [업그레이드 체크리스트](docs/UPGRADE_CHECKLIST.md)를 따릅니다.

## 보안 기준

### 로그인 지연 복구 및 진단 (v0.3.3)

- 로그인 복원이 12초를 넘기거나 실패하면 재시도/이 기기에서 다시 로그인 화면을 표시합니다. 늦게 정상 응답이 도착하면 자동으로 진행합니다. 시간 초과만으로 로그아웃하지 않습니다.
- 재로그인은 사용자 확인 후 해당 Supabase 프로젝트의 로그인 키 3개만 삭제합니다. 서버 기록, 설정, 임시 작성 내용 및 다른 기기의 로그인은 삭제하지 않습니다.
- 오류 화면 또는 **설정 > 내 데이터 > 로그인 진단 기록**에서 JSON 파일 받기/복사/삭제가 가능합니다. 장애가 사라진 뒤에도 같은 브라우저에서 받을 수 있습니다.
- 진단은 이 브라우저의 `goodlife-auth-diagnostics-v1`에 최근 7일·최대 80건만 보관합니다. 앱 실행/진단 읽기/기록 시 만료 항목을 정리하며, 브라우저가 닫혀 있는 동안 별도 삭제 작업은 실행하지 않습니다. 서버 전송 및 Supabase 용량 사용은 없습니다. 계정별 활동 이력이 아닌 비식별 기기 진단이며 다른 브라우저와 공유되지 않습니다.
- 수집: 시간(UTC ISO 내보내기 기준), 앱 버전, 페이지 실행별 임시 난수, 로그인 처리 단계/대기 시간, 온라인/화면 상태, 브라우저/OS 종류, 인증 요청 종류·상태 코드·소요 시간, 제한된 SDK 오류 코드, 해당 인증 잠금의 보유/대기 개수. 잠금 개수는 충돌의 단서이지 다른 탭 충돌을 확정하는 증거는 아닙니다.
- 제외: 이메일·이름·사용자 ID·비밀번호·토큰·API 키·원본 오류 메시지/스택·요청/응답 본문·헤더·전체 URL/쿼리·개인 기록. 일기/튜터/Storage 요청은 계측하지 않습니다. 인증 요청은 내용이나 재시도/취소 방식을 변경하지 않고 상태만 관찰합니다.
- 저장 제한/용량 부족이면 진단은 메모리에만 남습니다. 안내가 보일 때 창을 닫기 전에 파일을 받으세요. 여러 탭의 동시 기록은 최선 노력 방식이며 일부 이벤트가 누락될 수 있습니다.
- 해석: `restore_timeout` 앞의 `http_started` 이후 `http_slow`는 요청 응답 지연, `http_finished`의 4xx/5xx는 인증 서버 응답, `http_failed`는 네트워크/취소 오류의 단서입니다. 요청 없이 대기하는 경우 `lock_snapshot`과 `visibility_changed`를 함께 확인합니다. `session_ready`는 복원 결과이며 `hasSession: false`는 정상 비로그인일 수도 있습니다.
- v0.3.3 로그인 진단 기능에는 별도 SQL 적용이나 Edge Function 재배포가 필요 없습니다.

검증: `npm test`, `npm run build`, Playwright가 준비된 환경의 `node tests/auth-recovery.browser.mjs`. 브라우저 테스트는 격리된 가짜 계정과 모의 API만 사용합니다. 이전 로딩 동작은 `AUTH_BASELINE=1`로 재현할 수 있습니다.

### 사용자 데이터 보호

- `records`, 설정, 사진은 사용자 ID와 RLS로 분리합니다.
- 사진은 private bucket에 저장하고 만료되는 signed URL로 표시합니다.
- 프로필 `role`은 브라우저에서 변경할 수 없고 service-role 서버 코드에서만 관리합니다.
- 관리자 회원 목록과 개인 기록 접근 권한은 별개입니다.
- `.env`, service role key, 외부 API secret은 Git에 커밋하지 않습니다.
