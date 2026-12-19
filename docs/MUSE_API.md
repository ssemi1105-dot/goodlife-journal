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
| `GET /api/v1/tmdb/search` | read | 200 | 영화·TV 작품 후보 검색 |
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
- `lineItems`에서는 금액을 직접 쓰거나 단가와 수량을 지정한다. 같은 항목에 `amount`와 `unitPrice`를 함께 입력하지 않는다. `dateRange`는 `{"start":"2026-12-17","end":"2026-12-18"}`처럼 보낸다. 사진·파일과 운동 원본 데이터는 입력할 수 없다.
- 영상시청은 제목만 쓰거나 아래 방법으로 TMDB 작품을 연결한다. `fields`의 `inputOnly: true`는 요청 전용 선택 필드다. `requires`에 적힌 필드는 함께 보낸다. `title.optionalWith`에 해당하는 두 값을 모두 보내면 제목을 생략할 수 있다.

## 영상시청과 TMDB

### 작품 ID를 아는 경우

`POST /api/v1/entries`

```json
{
  "category_id": "video",
  "data": {
    "date": "2026-12-19",
    "title": "듄 파트1",
    "tmdbId": 438631,
    "tmdbMediaType": "movie",
    "rating": 3.5,
    "memo": "설명없이 이걸 어떻게 이해하냐"
  }
}
```

- `tmdbId`는 1~2147483647 사이 정수, `tmdbMediaType`은 `movie` 또는 `tv`다. 두 값은 한 쌍이다. 직접 지정한 작품이 자동 검색보다 우선한다. `type: tmdb` 필드가 있는 분류(현재 `video`)에서만 이 두 값과 `tmdbAutoSearch`를 받는다. 다른 분류는 400으로 거절한다.
- 위 ID는 2021년 영화 Dune(한국어 제목 ‘듄’)이다. `title`을 문자열로 보내면 표시 제목은 ‘듄 파트1’이 된다. ID 연결 시 제목을 생략하거나 비워 두면 PATCH에서도 TMDB 제목 ‘듄’을 쓴다. 제목만 보내면 기존처럼 문자열로 저장한다. 이미 연결한 작품의 제목을 문자열만으로 교체하면 기존 포스터 연결도 해제된다. 메모만 수정하면 연결은 유지된다.
- 서버가 앱과 같은 `ko-KR` 설정으로 [영화](https://developer.themoviedb.org/reference/movie-details) 또는 [TV 상세](https://developer.themoviedb.org/reference/tv-series-details)를 가져온다. 포스터, 개봉·방영 연도, 원본 장르, 줄거리 등은 앱의 선택 형식으로 저장한다. 대분류 `mediaType`과 `detailGenres`가 비어 있을 때만 채운다. 요청에 적은 유효한 분류와 기존에 입력한 분류를 우선한다. 세부 장르에는 양식의 선택지만 사용한다.
- 조회 권한이 있으면 작성·수정 응답 및 `GET /api/v1/entries/:id`에서 `data.title`은 문자열이며, 연결된 항목에는 `data.tmdb`가 추가된다. 아래는 응답의 일부다. 포스터가 없으면 `posterUrl`은 `null`이고, 연도를 모르면 `year`는 빈 문자열이다. 원본 입력 세 필드는 그대로 반환하지 않는다. 작품 객체나 포스터 URL을 직접 쓰는 요청은 거절한다.

```json
{"data":{"title":"듄 파트1","data":{"title":"듄 파트1","mediaType":"영화","detailGenres":["SF"],"tmdb":{"id":438631,"mediaType":"movie","title":"듄 파트1","year":"2021","posterUrl":"https://image.tmdb.org/t/p/w342/example.jpg","genres":["SF","모험"],"overview":"사막 행성 이야기"}}}}
```

### 기존 기록에 포스터 붙이기

1. `GET /api/v1/entries?category_id=video&from=2026-12-19&to=2026-12-19&q=듄`으로 본인 기록을 찾는다. 여러 건이면 제목·날짜·메모를 대조해 대상을 확인한다. 목록에서 찾은 `id`로 `GET /api/v1/entries/:id`를 호출한다.
2. `PATCH /api/v1/entries/:id`에 최신 `updated_at`과 아래 데이터를 보낸다. ‘듄 파트1’ 표기를 유지하려면 `title`도 포함한다. 기존 평점·메모·시청일은 다시 보낼 필요가 없다.

```json
{"updated_at":"2026-12-19T01:30:00Z","data":{"title":"듄 파트1","tmdbId":438631,"tmdbMediaType":"movie"}}
```

3. 같은 ID를 다시 조회해 `data.tmdb.id`, `data.tmdb.posterUrl`과 평점·메모·시청일을 확인한다. `409 conflict`라면 최신 내용을 다시 확인한다. 새 기록을 만들지 않는다.

### ID를 모르는 경우

`GET /api/v1/tmdb/search?q=듄%20파트1&media_type=movie`

`q`는 글자나 숫자가 포함된 1~120자 검색어다. `media_type`은 `movie`, `tv`, `all` 중 하나이며 기본값은 `all`이다. 중복 파라미터와 정의되지 않은 파라미터는 거절한다. 결과는 최대 10개다. 후보가 없으면 `{"data":[]}`를 반환한다. 아래 예시의 포스터 경로와 인기도는 설명용이다.

```json
{"data":[{"tmdbId":438631,"tmdbMediaType":"movie","title":"듄","originalTitle":"Dune","releaseYear":2021,"posterUrl":"https://image.tmdb.org/t/p/w342/example.jpg","popularity":15.2,"matchScore":100}]}
```

서버는 원문·공백과 구두점을 제거한 표기·기본 제목·회차·알려진 영문 표기 등 최대 6개 검색어를 [TMDB 검색](https://developer.themoviedb.org/reference/search-multi)에 사용한다. 영화·TV의 같은 숫자 ID는 다른 작품일 수 있어 유형과 ID가 모두 같은 후보만 합친다. 제목과 원제, 회차, 연도를 비교해 0~100점으로 정렬하고 동점일 때만 인기도를 쓴다. `releaseYear`와 `posterUrl`은 값이 없으면 `null`이다. 후보를 확인하면 원하는 유형과 ID를 위 요청에 넣는다.

자동 연결은 POST 또는 PATCH의 `data`에 `"tmdbAutoSearch":true`와 `title`을 함께 보낼 때만 시도한다. 검색에 필요한 제목만 외부에 보내며, 기존 메모와 평점은 전송하지 않는다.

```json
{"category_id":"video","data":{"date":"2026-12-19","title":"듄파트원","tmdbAutoSearch":true}}
```

1위가 90점 이상이고 2위가 있으면 12점 이상 앞서야 한다. ‘듄 파트1’, ‘듄파트원’, ‘듄1’, ‘듄 1편’, ‘Dune Part One’은 검색 결과에 일치하는 영화 438631이 있어야 연결된다. ‘듄 파트2’는 693134다. ‘듄’ 단독은 항상 확인이 필요하다. TV 시즌 번호만으로도 자동 확정하지 않는다.

자동 선택이 불확실하면 **저장하지 않고** `409 tmdb_ambiguous`와 `error.candidates`를 반환한다. 후보 형식은 검색 결과와 같고 결과가 없으면 빈 배열이다. 아래 예시는 두 후보만 발췌했다.

```json
{
  "error": {
    "code": "tmdb_ambiguous",
    "message": "작품을 확정할 수 없어요. 후보를 확인한 뒤 tmdbId와 tmdbMediaType을 보내주세요.",
    "candidates": [
      {"tmdbId":438631,"tmdbMediaType":"movie","title":"듄","originalTitle":"Dune","releaseYear":2021,"posterUrl":"https://image.tmdb.org/t/p/w342/example.jpg","popularity":15.2,"matchScore":96},
      {"tmdbId":841,"tmdbMediaType":"movie","title":"사구","originalTitle":"Dune","releaseYear":1984,"posterUrl":null,"popularity":8.1,"matchScore":96}
    ]
  }
}
```

Muse는 연도와 유형을 확인한 뒤 원래 요청에 ID와 유형을 추가해 다시 보낸다. 판단하기 어려우면 사용자에게 확인한다. 검색이나 상세 조회가 실패해도 기록은 작성·수정되지 않는다.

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
| 400 | `tmdb_id_required`, `tmdb_media_type_required` | 메시지에 나온 누락 필드를 추가 |
| 400 | `tmdb_invalid_id`, `tmdb_invalid_media_type`, `tmdb_not_found` | ID의 범위, 유형과 작품 존재 여부 확인 |
| 401 | `unauthorized` | 토큰 누락, 형식 오류, 만료 또는 폐기 여부 확인 |
| 403 | `forbidden` | 유효한 토큰이 요청 권한을 갖고 있는지 확인 |
| 404 | `not_found` | 없는 항목, 타인 기록 및 제외된 기록을 동일하게 처리 |
| 405 | `method_not_allowed` | 허용된 방식만 사용 |
| 409 | `conflict` | 최신 기록을 확인한 후 다시 시도 |
| 409 | `tmdb_ambiguous` | `error.candidates`에서 작품을 확인하고 ID와 유형을 지정 |
| 413, 415 | `too_large`, `unsupported_type` | 본문 크기와 JSON 형식 확인 |
| 502 | `tmdb_unavailable` | TMDB 통신 실패, 시간 초과, 잘못된 응답. 잠시 후 재시도 |
| 503 | `tmdb_not_configured` | Supabase의 TMDB 키 등록 여부 확인 |
| 503 | `not_configured`, `database_error`, `unavailable` | 서버 설정과 연결 상태 확인. 쓰기 요청은 반영 여부부터 확인 |

## 배포와 복구

1. [SQL](../supabase/migrations/202612170003_api_tokens.sql)로 `api_tokens`를 추가한다. 로그인과 기존 기록 테이블의 정책은 유지한다. 토큰 테이블에는 RLS를 적용하며 익명·로그인 클라이언트의 직접 접근을 차단한다. 인증용 원문은 32바이트 난수로 생성하며 SHA-256 해시와 식별용 접두어를 보관한다.
2. TMDB 확장에는 추가 SQL이 없다. 기존 Supabase 서버 시크릿 `TMDB_API_KEY`를 사용한다. 공유 모듈 `supabase/functions/_shared/tmdb.mjs`를 포함해 앱 검색은 `supabase functions deploy tmdb-search --project-ref YOUR_PROJECT_REF --use-api`로 JWT 검증을 유지한다. 개인 API는 `supabase functions deploy muse-api --project-ref YOUR_PROJECT_REF --use-api --no-verify-jwt`로 배포한다. 이 함수만 불투명한 개인 토큰을 직접 검사한다. `/api/tokens` 관리 경로는 Supabase Auth의 `getUser`로 로그인 세션을 검증하고 `/api/v1/*`는 해시, 만료, 폐기 및 권한을 확인한다. [Supabase 인증 헤더 안내](https://supabase.com/docs/guides/functions/auth-headers)
3. 서버용 키는 Supabase 함수 환경에서만 읽는다. Vercel에는 기존 공개 `VITE_SUPABASE_URL`과 `VITE_SUPABASE_ANON_KEY`만 필요하다. `vercel.json`과 `api/muse.js`가 API 요청을 전용 함수로 전달한다. [Vercel Node 함수 안내](https://vercel.com/docs/functions/runtimes/node-js)
4. `npm test`, `npm run test:security`, `npm run build`와 `node tests/muse-tokens.browser.mjs`로 모의 계정과 격리 DB에서 확인한다. TMDB만 검증할 때는 `node --test tests/muse-tmdb-api.test.mjs tests/muse-tmdb-search.test.mjs tests/muse-tmdb-mapping.test.mjs`를 사용한다. 별도 설치 시 `PGLITE_PACKAGE`와 `PLAYWRIGHT_PACKAGE`로 경로를 지정한다. Vite 단독 개발 서버는 Vercel API를 제공하지 않는다. 배포 후 인증 없는 `/api/tokens`, `/api/v1/me`, `/api/v1/tmdb/search?q=듄`의 JSON 401과 설정 화면 버전을 확인한다.
5. 개별 토큰 유출 시 해당 사용자 설정에서 폐기한다. 긴급 중단이 필요하면 서버의 `muse-api` 함수 접근부터 차단한다. Vercel만 되돌리면 직접 함수 주소가 남을 수 있다. 기존 기록과 토큰 폐기 이력은 보존한다.
