# Goodlife 개인 API v1

Muse가 로그인한 사용자의 허락을 받아 본인 생활 기록에 접근하는 API다. 운영 기본 주소는 `https://goodlife-journal.vercel.app/api/v1`이다. 아래의 모든 예시는 가상 데이터다.

## 연결하기

1. 본인 계정으로 Goodlife에 로그인해 **설정 → 알림/연동 → Muse API 토큰 → 관리 → 새 토큰 발급**을 누른다.
2. 용도를 알아볼 이름을 입력한다. 기본값은 조회와 30일이다. 기록을 입력하고 수정하려면 **작성·수정**도 선택한다. 한국 시간 기준으로 선택한 날의 마지막 순간까지 유효하며 만료일 없음도 가능하다.
3. **토큰 발급** 직후 한 번만 보이는 원문을 복사해 Muse의 비밀값 저장 기능에 넣는다. 채팅, URL, 소스, 로그, 캡처에 넣지 않는다. **저장했어요**를 누르면 다시 조회할 수 없다. 원문을 잃어버렸거나 발급 도중 연결이 끊겼다면 목록을 새로고침해 해당 항목을 폐기한 후 다시 발급한다.
4. Muse가 요청마다 `Authorization: Bearer <토큰>`을 보내도록 설정한다. `GET /me`로 연결된 사용자 ID와 권한을 확인한다. 두 사용자는 각자 토큰을 발급하고 별도로 보관한다.
5. 목록에서 이름, 식별용 앞부분, 권한, 발급·만료·최근 사용 시각과 폐기 여부를 확인한다. 폐기하면 이후의 인증을 차단한다. 이미 승인되어 처리 중인 요청이나 저장한 기록은 취소되지 않는다.

토큰의 범위는 개인 생활 기록 전체다. 조회 권한으로는 병원·월급·메모 등 민감한 정보도 읽을 수 있다. 숨긴 카테고리도 포함한다. 다른 사용자나 친구의 공유 기록, 영상 비교, 휴지통, 별도 개인 일정, 로그인 정보, 사진과 저장 경로는 제공하지 않는다. 삭제 API는 없다. Muse가 만든 생활 기록도 일반 기록이므로 사용자가 Google 동기화를 켰다면 기존 [생활 기록 전송 규칙](GOOGLE_CALENDAR_SETUP.md)이 적용된다.

## 요청 규칙

- HTTPS와 UTF-8 JSON을 사용한다. `POST`와 `PATCH`는 `Content-Type: application/json` 및 최대 64KiB의 본문이 필요하다.
- `read`는 조회, `write`는 생성과 수정 권한이다. 두 권한은 독립적이다. `/me`는 둘 중 어느 하나로 호출할 수 있다. 토큰 관리에는 Goodlife 로그인 세션이 필요하다.
- 날짜는 `YYYY-MM-DD`, 시각은 시간대가 있는 ISO 8601, 금액과 평점은 JSON 숫자다. 날짜 범위는 양 끝을 포함한다. 성공 응답은 `data`로 감싸며 목록에는 `pagination`을 추가한다.
- 식별자, 소유자, 공개 범위와 계산 결과는 서버가 정한다. `user_id`, `visibility` 등 지정하지 않은 키와 중복 검색 조건을 보내면 요청을 거부한다. 새 기록은 비공개다. 수정은 기존 공개 설정을 유지한다.

| 메서드와 경로 | 권한 | 성공 | 용도 |
| --- | --- | --- | --- |
| `GET /api/v1/me` | 유효한 토큰 | 200 | 연결 확인 |
| `GET /api/v1/categories` | read | 200 | 26개 입력 양식 |
| `GET /api/v1/entries` | read | 200 | 검색과 페이지 조회 |
| `GET /api/v1/entries/:id` | read | 200 | 메뉴 등 하위 항목 포함 |
| `POST /api/v1/entries` | write | 201 | 한 건 작성 |
| `PATCH /api/v1/entries/:id` | write | 200 | 필드 단위 수정 |
| `GET /api/v1/stats/summary` | read | 200 | 기간 및 분류별 집계 |

## 연결 확인과 입력 양식

`GET /api/v1/me` 요청 예시다. 실제 토큰은 아래의 자리표시자를 대체하는 비밀값으로만 사용한다.

```http
GET /api/v1/me HTTP/1.1
Host: goodlife-journal.vercel.app
Authorization: Bearer <토큰>
```

```json
{"data":{"user_id":"1799bd6e-706b-4b5f-8cda-53d606c56c86","scopes":["read","write"],"expires_at":"2027-01-16T14:59:59.999Z"}}
```

`GET /api/v1/categories`에는 파라미터가 없다. 응답의 각 `template`은 작성용 뼈대다. `null`인 필수값을 채우고 필요한 선택 항목을 추가한다. 앱에서 사용하는 추가 필드도 `fields`에 포함한다. `fields[].fields`는 기간·하위 항목의 정의다. 다음은 일부 필드만 발췌한 예시다.

```json
{"data":[{"id":"dining","label":"외식","titleField":"restaurant","template":{"category_id":"dining","data":{"date":null,"restaurant":null}},"fields":[
  {"id":"date","label":"날짜","type":"date","required":true,"readOnly":false},
  {"id":"peopleCount","type":"number","requiredWhen":{"payRelation":"더치페이"}},
  {"id":"menuItems","type":"lineItems","fields":[{"id":"name","type":"text"},{"id":"unitPrice","type":"money"},{"id":"quantity","type":"number"}]}
]}]}
```

- `required`와 `requiredWhen`을 확인한다. `readOnly`는 입력할 수 없다. `options`가 객체 배열이면 `value`를 사용한다. 숫자는 `min`, `max`, `step`을 따르고 평점은 0~5 범위에서 0.5 단위다.
- `lineItems`에서는 금액을 직접 쓰거나 단가와 수량을 지정한다. 같은 항목에 `amount`와 `unitPrice`를 함께 입력하지 않는다. `dateRange`는 `{"start":"2026-12-17","end":"2026-12-18"}`처럼 보낸다. 사진·파일, TMDB 객체와 운동 원본 데이터는 입력할 수 없다. 영상 작품명은 문자열로 보낸다.

## 조회와 검색

`GET /api/v1/entries?category_id=dining&from=2026-12-01&to=2026-12-31&q=칼국수&min_amount=5000&max_amount=10000&min_rating=4&page=1&page_size=20`

| 선택 파라미터 | 의미 |
| --- | --- |
| `category_id` | 양식의 분류 ID 한 개 |
| `from`, `to` | 실제 날짜의 시작과 끝. 생략한 쪽은 제한 없음 |
| `q` | 제목, 분류명, 메모와 하위 항목 등에서 대소문자를 구분하지 않는 부분 검색. 최대 120자 |
| `min_amount`, `max_amount` | 앱과 같이 개인 부담액과 수입액 중 큰 값에 적용하는 최솟값·최댓값 |
| `min_rating` | 최소 평점 0~5 |
| `page` | 1부터 시작. 기본 1, 최대 1,000,000 |
| `page_size` | 기본 20, 최대 100 |

검색을 마친 뒤 기록일, 생성 시각, ID 내림차순으로 나눈다. 아래는 한 건만 검색된 예시다.

```json
{"data":[{"id":"e916ef65-f694-46a5-b733-97ed6238478b","category_id":"dining","title":"해오름","occurred_on":"2026-12-17","amount":8000,"income_amount":0,"rating":4.5,"created_at":"2026-12-17T03:00:00Z","updated_at":"2026-12-17T03:00:00Z"}],"pagination":{"page":1,"page_size":20,"total":1,"has_more":false}}
```

## 작성과 상세 조회

`POST /api/v1/entries`의 본문 예시다. 전체 16,000원을 두 사람이 나눠 내면 앱이 계산한 본인 지출은 8,000원이다. 응답을 받지 못한 경우에는 날짜와 이름으로 먼저 확인한다. 같은 POST를 반복하면 별도 기록이 생길 수 있다.

```json
{"category_id":"dining","data":{"date":"2026-12-17","restaurant":"해오름","payRelation":"더치페이","peopleCount":2,"menuItems":[{"name":"칼국수","unitPrice":8000,"quantity":2}],"rating":4.5}}
```

조회 권한이 있는 경우 작성 응답과 `GET /api/v1/entries/e916ef65-f694-46a5-b733-97ed6238478b`의 상세 응답은 같은 형태다.

```json
{"data":{"id":"e916ef65-f694-46a5-b733-97ed6238478b","category_id":"dining","title":"해오름","occurred_on":"2026-12-17","amount":8000,"income_amount":0,"rating":4.5,"created_at":"2026-12-17T03:00:00Z","updated_at":"2026-12-17T03:00:00Z","data":{"date":"2026-12-17","restaurant":"해오름","payRelation":"더치페이","peopleCount":2,"menuItems":[{"name":"칼국수","amount":16000,"unitPrice":8000,"quantity":2}],"rating":4.5,"diningTotal":16000}}}
```

## 수정

`PATCH /api/v1/entries/e916ef65-f694-46a5-b733-97ed6238478b`

```json
{"updated_at":"2026-12-17T03:00:00Z","data":{"peopleCount":4}}
```

`data`에 수정할 필드만 넣는다. 배열 및 기간 객체는 해당 필드 전체를 교체한다. 분류 변경은 지원하지 않는다. 동시 수정에 대비해 상세 조회 결과의 `updated_at`을 그대로 포함하는 것을 권장한다. 값이 다르면 409가 반환된다. 생략해도 서버가 읽은 뒤 저장하기 전까지의 변경은 검사한다. 읽기 권한이 있으면 수정된 상세를 반환하며 위 예시의 부담액은 4,000원이 된다. 쓰기 전용 토큰은 작성·수정 모두 다음 항목만 받는다.

```json
{"data":{"id":"e916ef65-f694-46a5-b733-97ed6238478b","updated_at":"2026-12-17T03:20:00Z"}}
```

## 집계

`GET /api/v1/stats/summary?from=2026-12-01&to=2026-12-31`

`from`, `to`, `category_id`는 모두 선택 사항이다. 생략하면 전체 기간과 분류를 집계한다. 사용자의 지출·수입 설정을 적용한다. 집계 제외 분류도 건수에 포함된다.

```json
{"data":{"from":"2026-12-01","to":"2026-12-31","count":2,"expense":8000,"income":3000000,"categories":[{"category_id":"dining","label":"외식","count":1,"expense":8000,"income":0},{"category_id":"salary","label":"월급","count":1,"expense":0,"income":3000000}]}}
```

## 오류

```json
{"error":{"code":"forbidden","message":"이 작업에 필요한 토큰 권한이 없어요."}}
```

| HTTP | 코드 | 처리 |
| --- | --- | --- |
| 400 | `invalid_input`, `ledger_error` | 키, 날짜, 범위, 허용값 또는 매도 전 보유량 확인 |
| 401 | `unauthorized` | 토큰 누락, 형식 오류, 만료 또는 폐기 여부 확인 |
| 403 | `forbidden` | 유효한 토큰이 요청 권한을 갖고 있는지 확인 |
| 404 | `not_found` | 없는 항목, 타인 기록 및 제외된 기록을 동일하게 처리 |
| 405 | `method_not_allowed` | 허용된 방식만 사용 |
| 409 | `conflict` | 최신 기록을 확인한 후 다시 시도 |
| 413, 415 | `too_large`, `unsupported_type` | 본문 크기와 JSON 형식 확인 |
| 503 | `not_configured`, `database_error`, `unavailable` | 서버 설정과 연결 상태 확인. 쓰기 요청은 반영 여부부터 확인 |

## 배포와 복구

1. [SQL](../supabase/migrations/202612170003_api_tokens.sql)로 `api_tokens`를 추가한다. 로그인과 기존 기록 테이블의 정책은 유지한다. 토큰 테이블에는 RLS를 적용하며 익명·로그인 클라이언트의 직접 접근을 차단한다. 인증용 원문은 32바이트 난수로 생성하며 SHA-256 해시와 식별용 접두어를 보관한다.
2. 프로젝트 루트에서 `supabase functions deploy muse-api --project-ref YOUR_PROJECT_REF --use-api --no-verify-jwt`로 이 함수만 배포한다. 개인 토큰은 불투명한 난수이므로 게이트웨이의 JWT 검증 대상에서 제외한다. 이 함수 내부에서 모든 요청을 검사한다. `/api/tokens` 관리 경로는 Supabase Auth의 `getUser`로 로그인 세션을 검증하고 `/api/v1/*`는 해시, 만료, 폐기 및 권한을 확인한다. 다른 함수의 인증 설정은 그대로 둔다. [Supabase 인증 헤더 안내](https://supabase.com/docs/guides/functions/auth-headers)
3. 서버용 키는 Supabase 함수 환경에서만 읽는다. Vercel에는 기존 공개 `VITE_SUPABASE_URL`과 `VITE_SUPABASE_ANON_KEY`만 필요하다. `vercel.json`과 `api/muse.js`가 API 요청을 전용 함수로 전달한다. [Vercel Node 함수 안내](https://vercel.com/docs/functions/runtimes/node-js)
4. `npm test`, `npm run test:security`, `npm run build`와 `node tests/muse-tokens.browser.mjs`로 모의 계정과 격리 DB에서 확인한다. 별도 설치 시 `PGLITE_PACKAGE`와 `PLAYWRIGHT_PACKAGE`로 경로를 지정한다. Vite 단독 개발 서버는 Vercel API를 제공하지 않는다. 배포 후 인증 없는 두 API 경로의 JSON 401과 설정 화면의 버전을 확인한다.
5. 개별 토큰 유출 시 해당 사용자 설정에서 폐기한다. 긴급 중단이 필요하면 서버의 `muse-api` 함수 접근부터 차단한다. Vercel만 되돌리면 직접 함수 주소가 남을 수 있다. 기존 기록과 토큰 폐기 이력은 보존한다.
