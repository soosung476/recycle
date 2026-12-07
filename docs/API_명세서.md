# API 명세서

재활용 수거함 수거 우선순위 웹앱의 FastAPI 백엔드가 제공하는 API를 정리합니다. 요청 경로·메서드, 입력·응답 형식, 인증·권한과 주요 오류 코드를 담았습니다. 경로·필드·오류 코드는 OpenAPI 스냅숏 [`frontend/openapi.json`](../frontend/openapi.json)과 백엔드 코드(`backend/app`)를 기준으로 했습니다. 설치·실행 방법은 [readMe.Md](../readMe.Md)를 봅니다.

| 항목 | 내용 |
|---|---|
| 기본 주소 | `http://localhost:8000` |
| API 경로 | `/api/v1/…` (관리자 API는 `/api/v1/admin/…`) |
| 호출하는 화면 | 프런트엔드 `http://localhost:5173` |
| 데이터 형식 | JSON(UTF-8). 결과 파일 업로드만 `multipart/form-data`, 오류 행 다운로드는 `text/csv` |
| 인증 | HttpOnly 쿠키 `access_token`·`refresh_token` |
| 엔드포인트 | 63개: 공통·인증 8, 내 정보 4, 대시보드 6, 수거함·점검 요청 7, 조치 요청 관리 3, 전처리 결과 관리 9, 별도 데이터 관리·구역 5, 회원 관리 11, 권한·메뉴 관리 10 |

관련 문서: [요구사항 정의서](./요구사항_정의서.md) · [테이블 정의서](./테이블_정의서.md) · [아키텍처 구성도](./아키텍처_구성도.md)

## 목차

1. [공통 규약](#1-공통-규약)
2. [오류 코드표](#2-오류-코드표)
3. [엔드포인트 요약](#3-엔드포인트-요약)
4. [엔드포인트 상세](#4-엔드포인트-상세)
5. [전체 스키마 확인](#5-전체-스키마-확인)

---

## 1. 공통 규약

### 1.1 경로 규칙

- 모든 API는 `/api/v1` 아래에 있고, 화면 단위로 경로를 나눕니다.
- `/api/v1/admin/…`은 관리자 영역입니다. 관리자 로그인(`POST /api/v1/admin/auth/login`)을 뺀 모든 관리자 API는 관리자 3역할(`super_admin`·`mid_admin`·`admin`)만 부를 수 있고, `user`는 403 `FORBIDDEN`입니다.
- 대시보드와 수거함은 사용자 경로(`/api/v1/dashboard`·`/api/v1/bins`)와 관리자 경로(`/api/v1/admin/dashboard`·`/api/v1/admin/bins`)가 따로 있습니다. 요청·응답 형식은 같고 **데이터 범위만** 다릅니다(사용자는 배정된 담당 구역, 관리자는 전체 구역).
- 상태를 바꾸는 API는 `GET`으로 만들지 않습니다. 허용되지 않는 메서드로 부르면 405 `METHOD_NOT_ALLOWED`, 없는 경로는 404 `NOT_FOUND`입니다.

### 1.2 인증: 토큰 쿠키

로그인에 성공하면 서버가 두 쿠키를 `Set-Cookie`로 내려 줍니다. 토큰은 응답 본문과 localStorage에 두지 않으며, 브라우저가 쿠키를 자동으로 보냅니다.

| 쿠키 | 값 | Path | Max-Age | 속성 |
|---|---|---|---|---|
| `access_token` | JWT(HS256). 클레임 `sub`(회원 ID)·`sid`(토큰 묶음 ID)·`iat`·`exp` | `/api` | 28800초(8시간). 토큰 묶음의 남은 시간보다 길지 않음 | `HttpOnly; SameSite=Lax` |
| `refresh_token` | 무작위 값 | `/api/v1/auth` | 토큰 묶음의 남은 초(로그인 직후 86400초) | `HttpOnly; SameSite=Lax` |

- Domain은 생략하고, 로컬 HTTP이므로 `Secure`는 붙이지 않습니다. 브라우저 주소와 API 주소는 모두 `localhost`로 맞춥니다(`127.0.0.1`과 섞으면 출처와 쿠키가 달라집니다).
- **토큰 묶음과 만료**: 로그인 한 번이 토큰 묶음 하나입니다. 묶음은 로그인부터 24시간 뒤 만료되고(유휴 만료 없음), 액세스 토큰은 8시간이며 묶음 만료를 넘지 않습니다.
- **리프레시 토큰 회전**: `POST /api/v1/auth/refresh`를 부를 때마다 리프레시 토큰이 새 값으로 바뀝니다(만료는 묶음 만료를 이어받음). 이미 쓴 리프레시 토큰이 다시 오면 탈취로 보고 그 묶음 전체를 폐기하므로, 갱신 요청은 한 번에 하나만 보냅니다.
- **매 요청 검사**: 보호 API는 액세스 토큰의 서명·만료와 함께 DB에서 회원(존재·미삭제·활성)과 토큰 묶음(미폐기·미만료)을 매번 확인합니다(캐시 없음). 실패하면 401 `UNAUTHORIZED`입니다.
- **로그인 영역 분리**: 사용자 로그인은 `user`만, 관리자 로그인은 관리자 3역할만 성공합니다. 다른 영역 계정은 비밀번호가 맞아도 401 `INVALID_CREDENTIALS`이고 쿠키를 주지 않습니다. 관리자도 갱신·로그아웃은 같은 `/api/v1/auth/refresh`·`/api/v1/auth/logout`을 씁니다.
- **로그인 잠금**: 같은 아이디로 5회 연속 실패하면 15분 동안 잠깁니다. 잠금 중에는 맞는 비밀번호도 401 `INVALID_CREDENTIALS`입니다.
- **임시 비밀번호 상태**: 관리자가 임시 비밀번호를 발급한 회원(`must_change_password: true`)은 아래 5개 API만 쓸 수 있고, 그 밖의 보호 API는 403 `PASSWORD_CHANGE_REQUIRED`입니다.
  `GET /api/v1/auth/me`, `GET /api/v1/auth/permissions`(이때는 빈 메뉴), `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `PUT /api/v1/me/password/temporary`

**프런트엔드 연동 순서**

1. 로그인(`POST /api/v1/auth/login` 또는 `POST /api/v1/admin/auth/login`) → 200 `AuthSession`과 두 쿠키를 받습니다.
2. 보호 API를 부릅니다. 401을 받으면 `POST /api/v1/auth/refresh`를 한 번만 부르고, 성공하면 원래 요청을 한 번 다시 보냅니다.
3. 갱신이 401이면 서버가 두 쿠키를 이미 지운 상태이므로 로그인 화면으로 보냅니다.
4. 로그아웃(`POST /api/v1/auth/logout`) → 204와 함께 두 쿠키가 지워집니다.

### 1.3 권한: 역할·메뉴·기능

**역할**(계정당 하나)

| API 값 | 이름 | 로그인 API | 메뉴 영역 |
|---|---|---|---|
| `super_admin` | 최고관리자 | 관리자 로그인 | 관리자 |
| `mid_admin` | 중간관리자 | 관리자 로그인 | 관리자 |
| `admin` | 일반 관리자 | 관리자 로그인 | 관리자 |
| `user` | 사용자 | 사용자 로그인 | 사용자 |

**기능(Action)** 7개: `read` 조회, `create` 등록, `update` 수정, `delete` 삭제, `download` 다운로드, `apply` 파일 반영, `status` 상태 변경

**권한 검사 방식**

- 메뉴 권한이 필요한 API는 매 요청 DB에서 `메뉴 키 · 기능`을 확인합니다(캐시 없음). 메뉴와 그 상위 메뉴가 모두 활성이고, 회원의 역할에 메뉴 접근권과 그 기능 실행권이 있어야 통과하며, 아니면 403 `FORBIDDEN`입니다. 권한을 바꾸면 다시 로그인하지 않아도 다음 요청부터 적용됩니다.
- 관리자 API(`/api/v1/admin/…`)는 메뉴 권한보다 먼저 관리자 3역할인지 확인합니다.
- 내 정보(`/api/v1/me` 계열)와 `GET /api/v1/auth/me`·`GET /api/v1/auth/permissions`는 로그인만 확인합니다.
- 메뉴 설정(`/api/v1/admin/menus`)은 메뉴 권한이 아니라 최고관리자 역할로만 확인합니다.
- 구역 목록(`GET /api/v1/admin/zones`)은 관리자 3역할이면 메뉴 권한 없이 씁니다.

**메뉴 키와 기본 권한**(권한을 주고받는 하위 메뉴. 기본 권한은 시드 값이며 권한·메뉴 관리에서 바꿀 수 있습니다)

| 영역 | 메뉴 키 | 메뉴 이름 · 화면 경로 | 사용 가능한 기능 | 기본 부여 | 이 메뉴로 검사하는 API |
|---|---|---|---|---|---|
| 사용자 | `dashboard` | 대시보드 · `/dashboard` | read | `user`: read | 사용자 대시보드 3개 |
| 사용자 | `bins` | 수거함 · `/bins` | read, create | `user`: read, create | 사용자 수거함 3개(read), 점검 요청 등록(create) |
| 관리자 | `admin_dashboard` | 대시보드 · `/admin/dashboard` | read | 관리자 3역할: read | 관리자 대시보드 3개 |
| 관리자 | `admin_bins` | 수거함 · `/admin/bins` | read | 관리자 3역할: read | 관리자 수거함 3개 |
| 관리자 | `admin_requests` | 조치 요청 관리 · `/admin/requests` | read, status | 관리자 3역할: read, status | 조치 요청 관리 3개 |
| 관리자 | `admin_results` | 전처리 결과 관리 · `/admin/results` | read, apply, download | `super_admin`·`mid_admin`: 셋 다, `admin`: read, download | 전처리 결과 관리 9개 |
| 관리자 | `admin_raw_data` | 별도 데이터 관리 · `/admin/raw-data` | read | 관리자 3역할: read | 원본 데이터 조회 4개 |
| 관리자 | `admin_members` | 회원 관리 · `/admin/members` | read, create, update, delete, status | `super_admin`: 다섯 개 모두, `mid_admin`·`admin`: delete 뺀 4개 | 회원 관리 11개 |
| 관리자 | `admin_permissions` | 권한·메뉴 관리 · `/admin/permissions` | read, update | 관리자 3역할: read, update | 권한 관리 8개 |

- 상위 메뉴(`user_analysis`·`user_account`·`admin_analysis`·`admin_operations`·`admin_system`·`admin_account`)에는 권한을 줄 수 없습니다(400 `PARENT_MENU_NOT_ASSIGNABLE`).
- 고정 메뉴(`my_profile`·`my_password`·`admin_my_profile`·`admin_my_password`와 두 '내 계정' 상위 메뉴)는 해당 영역 역할이 늘 접근하며, 권한을 바꾸거나 비활성화할 수 없습니다(400 `MENU_FIXED`).
- 권한·회원을 바꾸는 관리자 API는 **대상 역할이 요청자 역할보다 낮을 때만** 됩니다(최고관리자 → 중간관리자·일반 관리자·사용자, 중간관리자 → 일반 관리자·사용자, 일반 관리자 → 사용자). 동급·상위·본인은 403입니다. 중간관리자·일반 관리자의 권한 변경은 그 역할의 유효한 위임 범위 안에서만 됩니다.

### 1.4 CORS와 요청 출처 검사

| 항목 | 값 |
|---|---|
| 허용 출처 | `CORS_ALLOW_ORIGINS`(기본 `http://localhost:5173`, 와일드카드 불가) |
| 자격 증명 | `allow_credentials=True`. 프런트엔드는 모든 API 요청에 `credentials: "include"`를 지정 |
| 허용 메서드 | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` |
| 허용 요청 헤더 | `Accept`, `Accept-Language`, `Content-Language`, `Content-Type` |
| 노출 응답 헤더 | `X-Trace-Id`, `Content-Disposition`, `Retry-After` |

- CSRF 토큰은 쓰지 않습니다. 대신 `POST`·`PUT`·`PATCH`·`DELETE` 요청에 `Origin` 헤더가 있고 그 값이 허용 출처가 아니면, 처리하기 전에 403 `ORIGIN_NOT_ALLOWED`로 거부합니다. `Origin`이 없는 요청(curl 같은 비브라우저 도구)은 통과합니다.
- Swagger UI(`http://localhost:8000/docs`)에서 `POST`를 시험하려면 `CORS_ALLOW_ORIGINS`에 `http://localhost:8000`을 더합니다(예: `http://localhost:5173,http://localhost:8000`).

### 1.5 요청 형식

- JSON 본문은 `Content-Type: application/json`으로 보냅니다. 요청 모델은 알 수 없는 필드를 받지 않으며 400 `VALIDATION_ERROR`(그 필드를 `field`에 담음)로 거부합니다.
- **조회 조건은 URL 쿼리가 아니라 POST 본문으로 보냅니다(F3).** 그래서 이 API에는 쿼리 매개변수가 없고, 경로 매개변수는 대상 ID(UUID)·역할·메뉴 키·기능만 씁니다. 조건이 없는 조회(필터 선택지, 단건 상세 등)만 `GET`입니다.
- 파일은 `multipart/form-data`로 보냅니다(`POST /api/v1/admin/results/uploads` 하나).
- 수치는 JSON 숫자로 주고받습니다(DB의 DECIMAL 값도 문자열이 아님). 값이 없으면 `null`입니다.
- 경로의 UUID 형식이 틀리면 400 `VALIDATION_ERROR`(`field`에 매개변수 이름)입니다.

### 1.6 날짜·시간 형식

- 저장·입력·표시는 모두 **KST**입니다. API 입출력은 정확히 `YYYY-MM-DD HH:mm:ss` 문자열만 씁니다(예: `2026-11-28 00:00:00`).
- `T` 구분자(`2026-11-28T00:00:00`), 시간대 접미사(`+09:00`, `Z`), 소수 초, 날짜만 있는 값(`2026-11-28`), 존재하지 않는 날짜는 400 `INVALID_DATETIME`과 `field`로 거부합니다.
- 범위 조건은 항상 `시작 <= 값 < 종료`입니다. 시작 >= 종료면 400 `INVALID_RANGE`(`field`는 종료 쪽)입니다. 한쪽만 주면 그쪽 조건만 적용합니다.
- **기준 기간**: 대시보드·수거함·반영된 결과 행 검색은 `period_start` 하나만 받고, 서버가 `period_end = period_start + 12시간`을 계산합니다. `period_start`는 정시(분·초 0)여야 하고, 아니면 400 `VALIDATION_ERROR`(`field: period_start`)입니다.

### 1.7 목록 응답

목록 API는 조회 조건과 페이지를 POST 본문으로 받고, 결과를 `{items, total, page, size}`로 감싸 돌려줍니다. 단건 응답은 감싸지 않습니다.

| 요청 필드 | 타입 | 기본값 | 범위 |
|---|---|---|---|
| `page` | integer | 1 | 1~100000 |
| `size` | integer | 20 | 1~100 |

```json
{
  "items": [ ... ],
  "total": 128,
  "page": 1,
  "size": 20
}
```

- `total`은 조건에 맞는 전체 건수입니다.
- 이 형식을 쓰는 API: 회원 검색·회원 이력, 원본 데이터 검색 3개, 반영된 결과 행 검색 2개, 조치 요청 목록, 위임 검색, 권한 이력 검색.
- 수거함 목록(`POST /api/v1/bins/list`·`POST /api/v1/admin/bins/list`)은 예외입니다. `size`는 10·20·50만 받고, 목록이 `result` 안에 들어 있으며, `page`가 마지막 쪽보다 크면 마지막 쪽으로 보정합니다([4.4](#44-수거함점검-요청) 참고).

### 1.8 오류 응답

모든 오류는 같은 형식의 JSON입니다(OpenAPI 스키마 `ErrorResponse`).

```json
{
  "code": "VALIDATION_ERROR",
  "message": "필수 입력값입니다.",
  "field": "login_id"
}
```

| 필드 | 설명 |
|---|---|
| `code` | 오류 코드([2. 오류 코드표](#2-오류-코드표)) |
| `message` | 화면에 그대로 보여 줄 수 있는 한국어 안내 |
| `field` | (있을 때만) 고칠 입력란. 중첩 필드는 점으로 잇습니다(예: `sort.key`) |
| `row` | (있을 때만) 고칠 파일 행 번호(헤더가 1행) |
| `trace_id` | (500일 때만) 서버 로그를 찾는 추적 ID |

- 값이 없는 선택 항목은 응답에서 빠집니다.
- 입력 검증 실패는 422가 아니라 **400**입니다. 여러 오류가 있으면 첫 번째 하나만 주고, 입력 원문은 메시지에 넣지 않습니다.
- 서버 내부 오류는 `{"code": "INTERNAL_ERROR", "message": "...", "trace_id": "..."}`만 줍니다. 비밀번호·토큰·SQL·스택은 응답에 넣지 않습니다.
- 조치 요청 상태 변경의 409 두 가지만 본문에 `current`(현재 요청)를 더합니다([4.5](#45-조치-요청-관리) 참고).

### 1.9 상태 코드

| 상태 | 의미 | 대표 오류 코드 |
|---|---|---|
| 200 | 성공(본문 있음) | |
| 201 | 생성: 회원 가입(본문 없음), 회원 등록, 위임 생성, 점검 요청 등록, 결과 파일 업로드 | |
| 204 | 성공(본문 없음): 로그아웃, 비밀번호 변경, 임시 비밀번호 변경, 회원 삭제 | |
| 400 | 입력 오류(형식·길이·허용 값·알 수 없는 필드, 파일 내용) | `VALIDATION_ERROR`, `INVALID_DATETIME`, `INVALID_RANGE` 등 |
| 401 | 미인증·로그인 만료·로그인 실패 | `UNAUTHORIZED`, `INVALID_CREDENTIALS` |
| 403 | 권한 없음·위임 범위 밖·허용되지 않은 출처·임시 비밀번호 변경 필요 | `FORBIDDEN`, `ORIGIN_NOT_ALLOWED`, `PASSWORD_CHANGE_REQUIRED` |
| 404 | 없거나 삭제된 대상(다른 관리자의 묶음, 담당 구역 밖 수거함 포함) | `NOT_FOUND`, `BATCH_NOT_FOUND`, `BIN_NOT_FOUND`, `INSPECTION_REQUEST_NOT_FOUND` |
| 405 | 허용되지 않는 메서드 | `METHOD_NOT_ALLOWED` |
| 409 | 충돌: 아이디·이메일 중복, 마지막 최고관리자 변경, 처리 중 요청 중복, `version` 불일치·허용되지 않는 상태 전환, DB 잠금 충돌 | `DUPLICATE_*`, `LAST_SUPER_ADMIN`, `INSPECTION_*`, `CONCURRENT_UPDATE` |
| 429 | 새 묶음을 만드는 업로드가 너무 잦음 | `RATE_LIMITED` |
| 500 | 서버 내부 오류 | `INTERNAL_ERROR` |
| 503 | DB 연결 불가(헬스체크) | `DB_UNAVAILABLE` |

**모든 API에 공통으로 생길 수 있는 오류**(4절의 API별 '주요 오류'에서는 반복하지 않습니다)

| 상황 | 오류 |
|---|---|
| 로그인이 필요한 API | 401 `UNAUTHORIZED`, 403 `PASSWORD_CHANGE_REQUIRED`(임시 비밀번호 상태) |
| 권한 검사가 있는 API | 403 `FORBIDDEN` |
| 본문·경로 매개변수가 있는 API | 400 `VALIDATION_ERROR`(형식 위반·알 수 없는 필드) |
| `POST`·`PUT`·`PATCH`·`DELETE` | 403 `ORIGIN_NOT_ALLOWED`, 409 `CONCURRENT_UPDATE`(DB 잠금 충돌, 바뀐 것이 없으므로 같은 요청을 다시 보내면 됨) |
| 모든 API | 500 `INTERNAL_ERROR` |

### 1.10 응답 헤더

| 헤더 | 붙는 응답 | 설명 |
|---|---|---|
| `X-Trace-Id` | 모든 응답 | 요청 추적 ID. 500 본문의 `trace_id`와 같은 값 |
| `Set-Cookie` | 로그인 2개·갱신(발급), 로그아웃·임시 비밀번호 변경·갱신 실패(삭제) | 1.2의 두 쿠키 |
| `Retry-After` | 429 `RATE_LIMITED` | 다시 시도할 때까지 남은 초 |
| `Content-Disposition` | 오류 행 CSV 다운로드 | `attachment; filename="<result_type>_errors_<upload_id>.csv"` |
| `Cache-Control: no-store` | 임시 비밀번호 발급 | 응답을 저장하지 않음(`Pragma: no-cache`도 함께) |

---

## 2. 오류 코드표

`backend/app/core/errors.py`의 `ERROR_CATALOG`가 이 표의 원본입니다. HTTP 상태는 항상 코드표에서 정하고, 메시지는 상황에 따라 더 구체적인 문구로 바뀔 수 있습니다.

**공통**

| 코드 | HTTP | 기본 메시지 | 주로 나오는 곳 |
|---|---|---|---|
| `VALIDATION_ERROR` | 400 | 입력값이 올바르지 않습니다. | 모든 입력 검증(필수·길이·형식·허용 값·알 수 없는 필드). 담당 구역 밖·없는 구역(`zone_id`)과 수거함(`bin_id`), 정시가 아닌 `period_start` 등도 이 코드와 `field` |
| `INVALID_DATETIME` | 400 | YYYY-MM-DD HH:mm:ss 형식으로 입력하세요. | 날짜·시간 입력 전체 |
| `INVALID_RANGE` | 400 | 시작 시각은 종료 시각보다 앞서야 합니다. | 기간 검색 조건(원본 데이터·권한 이력) |
| `BAD_REQUEST` | 400 | 잘못된 요청입니다. | 임시 비밀번호와 같은 새 비밀번호(`field: new_password`) 등 |
| `UNAUTHORIZED` | 401 | 로그인이 필요합니다. | 쿠키 없음·만료·폐기, 갱신 실패 |
| `FORBIDDEN` | 403 | 권한이 없습니다. | 역할·메뉴 권한·위임 범위 밖, 관리 대상이 아닌 회원 |
| `NOT_FOUND` | 404 | 대상을 찾을 수 없습니다. | 없는 경로, 없거나 삭제된 회원·역할·메뉴·위임·업로드 |
| `METHOD_NOT_ALLOWED` | 405 | 허용되지 않는 요청 방식입니다. | 허용되지 않는 메서드 |
| `CONFLICT` | 409 | 다른 데이터와 충돌합니다. | 그 밖의 일반 충돌 |
| `CONCURRENT_UPDATE` | 409 | 다른 요청이 같은 정보를 동시에 바꾸고 있어 처리하지 못했습니다. 다시 시도하세요. | 상태를 바꾸는 API의 DB 잠금 충돌(교착·잠금 대기 초과 등) |
| `INTERNAL_ERROR` | 500 | 서버에서 오류가 발생했습니다. 잠시 후 다시 시도하고, 계속되면 추적 ID를 알려 주세요. | 처리되지 않은 예외(`trace_id` 포함) |
| `DB_UNAVAILABLE` | 503 | DB에 연결할 수 없습니다. 잠시 후 다시 시도하세요. | 헬스체크 |

**인증·내 정보**

| 코드 | HTTP | 기본 메시지 | 주로 나오는 곳 |
|---|---|---|---|
| `INVALID_CREDENTIALS` | 401 | 아이디 또는 비밀번호가 올바르지 않습니다. | 로그인 2개. 없는 아이디·틀린 비밀번호·잠김·비활성·삭제 계정·다른 로그인 영역 계정 모두 같은 응답 |
| `CURRENT_PASSWORD_MISMATCH` | 400 | 현재 비밀번호가 올바르지 않습니다. | 비밀번호 변경(`field: current_password`) |
| `PASSWORD_CHANGE_REQUIRED` | 403 | 임시 비밀번호를 새 비밀번호로 변경한 뒤 이용할 수 있습니다. | 임시 비밀번호 상태에서 허용 목록 밖 API |
| `PASSWORD_CHANGE_NOT_REQUIRED` | 403 | 임시 비밀번호 변경 대상이 아닙니다. 내 정보에서 비밀번호를 변경하세요. | 임시 비밀번호 변경 |
| `ORIGIN_NOT_ALLOWED` | 403 | 허용되지 않은 출처의 요청입니다. | `Origin`이 허용 출처가 아닌 `POST`·`PUT`·`PATCH`·`DELETE` |
| `DUPLICATE_LOGIN_ID` | 409 | 이미 사용 중인 아이디입니다. | 회원 가입, 관리자 회원 등록(`field: login_id`) |
| `DUPLICATE_EMAIL` | 409 | 이미 사용 중인 이메일입니다. | 회원 가입, 회원 등록, 내 정보 수정, 회원 정보 수정(`field: email`) |

**권한·메뉴**

| 코드 | HTTP | 기본 메시지 | 주로 나오는 곳 |
|---|---|---|---|
| `MENU_FIXED` | 400 | 고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다. | 권한 변경, 위임 생성, 메뉴 비활성화 |
| `MENU_AREA_MISMATCH` | 400 | 관리자 메뉴는 관리자 역할에만, 사용자 메뉴는 사용자 역할에만 줄 수 있습니다. | 권한 변경, 위임 생성 |
| `PARENT_MENU_NOT_ASSIGNABLE` | 400 | 상위 메뉴에는 권한을 줄 수 없습니다. 하위 메뉴를 선택하세요. | 권한 변경, 위임 생성 |
| `ACTION_NOT_AVAILABLE` | 400 | 이 메뉴에서 쓰지 않는 기능입니다. | 권한 변경, 위임 생성 |
| `INVALID_DELEGATION` | 400 | 위임은 사용자가 아닌 역할에, 그 역할보다 낮은 역할을 대상으로만 줄 수 있습니다. | 위임 생성(`field: grantee_role` 또는 `target_role`) |
| `DUPLICATE_DELEGATION` | 409 | 같은 위임이 이미 있습니다. | 위임 생성 |

**회원·구역·원본 데이터**

| 코드 | HTTP | 기본 메시지 | 주로 나오는 곳 |
|---|---|---|---|
| `LAST_SUPER_ADMIN` | 409 | 마지막 활성 최고관리자는 비활성화·삭제하거나 역할을 바꿀 수 없습니다. | 회원 상태 변경·삭제·역할 변경 |
| `ROLE_NOT_ASSIGNABLE` | 400 | 최고관리자 역할은 부여할 수 없습니다. | 회원 역할 변경(`field: role`) |
| `ZONE_ASSIGNMENT_NOT_ALLOWED` | 400 | 담당 구역은 사용자 역할 회원에게만 배정할 수 있습니다. | 담당 구역 교체 |
| `INVALID_NUMBER_RANGE` | 400 | 최솟값은 최댓값보다 클 수 없습니다. | 원본 데이터 검색의 수치 조건(`field`: 최대 쪽) |

**전처리 결과 업로드·반영**

| 코드 | HTTP | 기본 메시지 | 주로 나오는 곳 |
|---|---|---|---|
| `UNSUPPORTED_FILE_TYPE` | 400 | .xlsx 또는 .csv 파일만 올릴 수 있습니다. | 업로드(`field: file`) |
| `FILE_READ_ERROR` | 400 | 파일을 읽을 수 없습니다. 손상되지 않은 XLSX 또는 UTF-8 CSV를 다시 선택하세요. | 업로드(`field: file`) |
| `RESULT_SHEET_MISSING` | 400 | XLSX에 result 시트가 없습니다. | 업로드(`field: file`) |
| `INVALID_HEADER` | 400 | 첫 행 헤더가 결과 종류의 헤더와 다릅니다. | 업로드(`field: file`) |
| `EMPTY_FILE` | 400 | 헤더 아래에 데이터 행이 없습니다. | 업로드(`field: file`) |
| `FILE_TOO_LARGE` | 400 | 파일이 너무 커서 DB에 저장할 수 없습니다. 관리자에게 MariaDB max_allowed_packet을 늘리도록 요청하세요. | 업로드(`field: file`) |
| `INVALID_PERIOD` | 400 | 기준 기간(period_start·period_end)이 비었거나 올바르지 않습니다. | 업로드(`row`, `field`) |
| `PERIOD_MISMATCH` | 400 | 파일의 기준 기간이 묶음의 기간과 다릅니다. | `batch_id`를 넣은 업로드(`row`, `field`) |
| `BATCH_NOT_FOUND` | 404 | 업로드 묶음을 찾을 수 없습니다. | 없거나·다른 관리자의·만료된 묶음(취소된 묶음에 다시 업로드·취소·반영 포함) |
| `BATCH_NOT_READY` | 400 | 묶음을 반영할 수 없습니다. 두 결과 파일을 모두 올리고 오류를 고친 뒤 다시 반영하세요. | 반영 |
| `RATE_LIMITED` | 429 | 업로드 요청이 너무 잦습니다. 잠시 후 다시 시도하세요. | 새 묶음을 만드는 업로드(`Retry-After` 헤더) |

**수거함·점검 요청·조치 요청**

| 코드 | HTTP | 기본 메시지 | 주로 나오는 곳 |
|---|---|---|---|
| `BIN_NOT_FOUND` | 404 | 수거함을 찾을 수 없습니다. | 수거함 상세(없는 수거함과 담당 구역 밖 수거함이 같은 응답) |
| `INSPECTION_REQUEST_OPEN` | 409 | 이 수거함에는 처리 중인 점검 요청이 있습니다. | 점검 요청 등록 |
| `INSPECTION_REQUEST_NOT_FOUND` | 404 | 점검 요청을 찾을 수 없습니다. | 조치 요청 상세·상태 변경 |
| `INSPECTION_VERSION_CONFLICT` | 409 | 다른 관리자가 먼저 요청을 처리했습니다. 현재 상태를 확인한 뒤 다시 시도하세요. | 조치 요청 상태 변경(본문에 `current`) |
| `INSPECTION_INVALID_TRANSITION` | 409 | 현재 상태에서 바꿀 수 없는 상태입니다. | 조치 요청 상태 변경(본문에 `current`) |

> 코드표에 없는 HTTP 상태(예: 413·415)를 웹 서버가 직접 낼 때는 상태를 그대로 두고 `{"code": "HTTP_ERROR", "message": "요청을 처리할 수 없습니다."}`를 줍니다.

---

## 3. 엔드포인트 요약

- **인증**: `공개` 로그인 불필요 · `로그인` `access_token` 쿠키 필요 · `로그인*` 임시 비밀번호 상태에서도 호출 가능 · `리프레시` `refresh_token` 쿠키로 처리
- **권한**: `user`는 사용자 역할 전용, `관리자`는 관리자 3역할 전용(`user`는 403), `메뉴 키 · 기능`은 1.3의 메뉴 권한 검사

**공통·인증**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 1 | GET | `/api/v1/health` | 헬스체크(DB `SELECT 1`) | 공개 | - |
| 2 | POST | `/api/v1/auth/signup` | 회원 가입(`user` 역할, 바로 사용 가능) | 공개 | - |
| 3 | POST | `/api/v1/auth/login` | 사용자 로그인 | 공개 | `user` 계정만 성공 |
| 4 | POST | `/api/v1/admin/auth/login` | 관리자 로그인 | 공개 | 관리자 3역할 계정만 성공 |
| 5 | POST | `/api/v1/auth/refresh` | 토큰 갱신(리프레시 토큰 회전, 사용자·관리자 공통) | 리프레시 | - |
| 6 | POST | `/api/v1/auth/logout` | 로그아웃(현재 토큰 묶음 폐기, 두 쿠키 삭제) | 쿠키(없어도 204) | - |
| 7 | GET | `/api/v1/auth/me` | 로그인 상태 조회 | 로그인* | - |
| 8 | GET | `/api/v1/auth/permissions` | 내 메뉴·실행권 조회 | 로그인* | - |

**내 정보**(사용자·관리자 공통)

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 9 | GET | `/api/v1/me` | 내 정보 조회 | 로그인 | - |
| 10 | PATCH | `/api/v1/me` | 내 정보 수정(표시 이름·이메일·휴대전화) | 로그인 | - |
| 11 | PUT | `/api/v1/me/password` | 비밀번호 변경 | 로그인 | - |
| 12 | PUT | `/api/v1/me/password/temporary` | 임시 비밀번호를 새 비밀번호로 변경 | 로그인* | - |

**대시보드**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 13 | GET | `/api/v1/dashboard/filters` | 필터(구역·현재 결과가 있는 기간·기본 기간) | 로그인 | `user` · `dashboard` read |
| 14 | POST | `/api/v1/dashboard/summary` | 요약(KPI 2개·구역별 상세·수거함 목록) | 로그인 | `user` · `dashboard` read |
| 15 | POST | `/api/v1/dashboard/bin-hourly` | 선택 수거함의 시간대별 평균 적재율 | 로그인 | `user` · `dashboard` read |
| 16 | GET | `/api/v1/admin/dashboard/filters` | 필터(전체 구역) | 로그인 | 관리자 · `admin_dashboard` read |
| 17 | POST | `/api/v1/admin/dashboard/summary` | 요약(전체 구역) | 로그인 | 관리자 · `admin_dashboard` read |
| 18 | POST | `/api/v1/admin/dashboard/bin-hourly` | 선택 수거함 차트(전체 구역) | 로그인 | 관리자 · `admin_dashboard` read |

**수거함·점검 요청**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 19 | GET | `/api/v1/bins/filters` | 목록 필터(대시보드 필터 + 수거함 유형) | 로그인 | `user` · `bins` read |
| 20 | POST | `/api/v1/bins/list` | 목록(수거 권장·전체·미확인 탭, 검색·정렬·페이지) | 로그인 | `user` · `bins` read |
| 21 | POST | `/api/v1/bins/detail` | 상세(기준 정보·최신 상태·시간대 추이·점검 요청) | 로그인 | `user` · `bins` read |
| 22 | POST | `/api/v1/bins/inspection-requests` | 수거 점검 요청 등록 | 로그인 | `user` · `bins` create |
| 23 | GET | `/api/v1/admin/bins/filters` | 목록 필터(전체 구역) | 로그인 | 관리자 · `admin_bins` read |
| 24 | POST | `/api/v1/admin/bins/list` | 목록(전체 구역) | 로그인 | 관리자 · `admin_bins` read |
| 25 | POST | `/api/v1/admin/bins/detail` | 상세(전체 구역) | 로그인 | 관리자 · `admin_bins` read |

**조치 요청 관리**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 26 | POST | `/api/v1/admin/requests/list` | 조치 요청 목록(상태·수거함 검색) | 로그인 | 관리자 · `admin_requests` read |
| 27 | GET | `/api/v1/admin/requests/{request_id}` | 조치 요청 상세(수거함 정보·최신 상태·처리 이력) | 로그인 | 관리자 · `admin_requests` read |
| 28 | PUT | `/api/v1/admin/requests/{request_id}/status` | 상태 변경(결과·사유·처리자 기록, `version` 검사) | 로그인 | 관리자 · `admin_requests` status |

**전처리 결과 관리**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 29 | POST | `/api/v1/admin/results/uploads` | 결과 파일 업로드(검사·미리보기, 대기 묶음에 임시 저장) | 로그인 | 관리자 · `admin_results` apply |
| 30 | GET | `/api/v1/admin/results/batches` | 내 대기 묶음 목록 | 로그인 | 관리자 · `admin_results` read |
| 31 | GET | `/api/v1/admin/results/batches/{batch_id}` | 묶음 보기 | 로그인 | 관리자 · `admin_results` read |
| 32 | POST | `/api/v1/admin/results/batches/{batch_id}/cancel` | 묶음 취소 | 로그인 | 관리자 · `admin_results` apply |
| 33 | POST | `/api/v1/admin/results/batches/{batch_id}/apply` | 묶음 반영(그 기간의 현재 결과 교체) | 로그인 | 관리자 · `admin_results` apply |
| 34 | GET | `/api/v1/admin/results/uploads/{upload_id}/errors.csv` | 오류 행 CSV 다운로드 | 로그인 | 관리자 · `admin_results` download |
| 35 | GET | `/api/v1/admin/results/active` | 현재 결과(기간별 현재 파일) | 로그인 | 관리자 · `admin_results` read |
| 36 | POST | `/api/v1/admin/results/bin-latest/search` | 반영된 최신 상태 행 검색 | 로그인 | 관리자 · `admin_results` read |
| 37 | POST | `/api/v1/admin/results/bin-hourly/search` | 반영된 시간대 집계 행 검색 | 로그인 | 관리자 · `admin_results` read |

**별도 데이터 관리·구역**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 38 | GET | `/api/v1/admin/raw-data/files` | 원본 파일 목록(테이블·헤더·행 수·적재 기록) | 로그인 | 관리자 · `admin_raw_data` read |
| 39 | POST | `/api/v1/admin/raw-data/bins/search` | master 원본 검색 | 로그인 | 관리자 · `admin_raw_data` read |
| 40 | POST | `/api/v1/admin/raw-data/measurements/search` | 측정 원본 검색 | 로그인 | 관리자 · `admin_raw_data` read |
| 41 | POST | `/api/v1/admin/raw-data/collections/search` | 수거 원본 검색 | 로그인 | 관리자 · `admin_raw_data` read |
| 42 | GET | `/api/v1/admin/zones` | 구역 목록(구역별 수거함 수) | 로그인 | 관리자(메뉴 권한 없음) |

**회원 관리**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 43 | POST | `/api/v1/admin/members/search` | 회원 검색 | 로그인 | 관리자 · `admin_members` read |
| 44 | POST | `/api/v1/admin/members` | 신규 회원 등록(`user` 역할) | 로그인 | 관리자 · `admin_members` create |
| 45 | GET | `/api/v1/admin/members/{member_id}` | 회원 상세 | 로그인 | 관리자 · `admin_members` read |
| 46 | PATCH | `/api/v1/admin/members/{member_id}` | 회원 정보 수정 | 로그인 | 관리자 · `admin_members` update |
| 47 | DELETE | `/api/v1/admin/members/{member_id}` | 회원 삭제(소프트 삭제, 모든 로그인 종료) | 로그인 | 관리자 · `admin_members` delete |
| 48 | PUT | `/api/v1/admin/members/{member_id}/status` | 회원 활성·비활성 | 로그인 | 관리자 · `admin_members` status |
| 49 | PUT | `/api/v1/admin/members/{member_id}/role` | 회원 역할 변경 | 로그인 | 관리자 · `admin_members` update |
| 50 | POST | `/api/v1/admin/members/{member_id}/temporary-password` | 임시 비밀번호 발급 | 로그인 | 관리자 · `admin_members` update |
| 51 | POST | `/api/v1/admin/members/{member_id}/history` | 회원 이력 | 로그인 | 관리자 · `admin_members` read |
| 52 | GET | `/api/v1/admin/members/{member_id}/zones` | 회원 담당 구역 조회 | 로그인 | 관리자 · `admin_members` read |
| 53 | PUT | `/api/v1/admin/members/{member_id}/zones` | 회원 담당 구역 전체 교체 | 로그인 | 관리자 · `admin_members` update |

**권한·메뉴 관리**

| # | 메서드 | 경로 | 설명 | 인증 | 권한 |
|---|---|---|---|---|---|
| 54 | GET | `/api/v1/admin/permissions/roles` | 역할 목록과 관리 가능 여부 | 로그인 | 관리자 · `admin_permissions` read |
| 55 | GET | `/api/v1/admin/permissions/roles/{role}` | 역할의 메뉴별 접근권·실행권 | 로그인 | 관리자 · `admin_permissions` read |
| 56 | PUT | `/api/v1/admin/permissions/roles/{role}/menus/{menu_key}/access` | 메뉴 접근권 부여·회수 | 로그인 | 관리자 · `admin_permissions` update |
| 57 | PUT | `/api/v1/admin/permissions/roles/{role}/menus/{menu_key}/actions/{action}` | 기능 실행권 부여·회수 | 로그인 | 관리자 · `admin_permissions` update |
| 58 | POST | `/api/v1/admin/permissions/delegations/search` | 위임 검색 | 로그인 | 관리자 · `admin_permissions` read |
| 59 | POST | `/api/v1/admin/permissions/delegations` | 위임 생성 | 로그인 | 관리자 · `admin_permissions` update |
| 60 | PATCH | `/api/v1/admin/permissions/delegations/{delegation_id}` | 위임 유효 여부 변경 | 로그인 | 관리자 · `admin_permissions` update |
| 61 | POST | `/api/v1/admin/permissions/history/search` | 권한 변경 이력 검색 | 로그인 | 관리자 · `admin_permissions` read |
| 62 | GET | `/api/v1/admin/menus` | 메뉴 전체 트리 | 로그인 | 최고관리자만 |
| 63 | PATCH | `/api/v1/admin/menus/{menu_key}` | 메뉴 이름·순서·활성 변경 | 로그인 | 최고관리자만 |

---

## 4. 엔드포인트 상세

표기: 필드 타입 뒤 `?`는 `null`을 보내거나 받을 수 있다는 뜻입니다. '필수'가 아닌 요청 필드는 빼고 보내도 됩니다. 시각은 모두 KST `YYYY-MM-DD HH:mm:ss` 문자열입니다. 각 API의 '주요 오류'에는 1.9의 공통 오류를 빼고 적습니다.

### 4.1 공통·인증

#### [1] 헬스체크 · `GET /api/v1/health`

DB에 `SELECT 1`을 실행해 앱과 DB 상태를 확인합니다. 인증이 필요 없습니다.

- 응답 200 `HealthResponse`: `{"status": "ok", "database": "ok", "db_result": 1}`
- 주요 오류: 503 `DB_UNAVAILABLE`

#### [2] 회원 가입 · `POST /api/v1/auth/signup`

`user` 역할·직접 가입·활성 상태로 계정을 만듭니다. 토큰 쿠키는 주지 않으므로 가입 뒤 로그인합니다.

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `login_id` | string | 필수 | 앞뒤 공백 제거·소문자화한 뒤 영문·숫자·`_`·`-` 4~20자(`.` 불가). 소문자로 저장 |
| `display_name` | string | 필수 | 앞뒤 공백 제거 후 1~50자 |
| `email` | string | 필수 | 254자 이하. 대소문자 구분 없이 중복 검사 |
| `phone` | string? | | 공백·하이픈 제거 후 숫자 10~11자리 |
| `password` | string | 필수 | 12~128자. 공백을 지우지 않고 조합 규칙 없음 |
| `password_confirm` | string | 필수 | `password`와 같아야 함 |

```json
{
  "login_id": "user01",
  "display_name": "홍길동",
  "email": "user01@example.com",
  "phone": "010-0000-0000",
  "password": "<비밀번호>",
  "password_confirm": "<비밀번호>"
}
```

- 응답 201(본문 없음)
- 주요 오류: 400 `VALIDATION_ERROR`(`field`), 409 `DUPLICATE_LOGIN_ID`(`field: login_id`), 409 `DUPLICATE_EMAIL`(`field: email`). 삭제된 회원의 아이디·이메일도 다시 쓸 수 없습니다.

#### [3] · [4] 로그인 · `POST /api/v1/auth/login` · `POST /api/v1/admin/auth/login`

두 API는 본문과 응답이 같고, 성공하는 계정의 역할만 다릅니다(사용자 로그인은 `user`, 관리자 로그인은 관리자 3역할).

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `login_id` | string | 필수 | 1~100자. 가입과 같이 정규화하므로 대소문자를 가리지 않음 |
| `password` | string | 필수 | 1~128자 |

- 응답 200 `AuthSession`과 `Set-Cookie` 2개(`access_token`, `refresh_token`)

```json
{
  "user": {
    "id": "00000000-0000-7000-8000-000000000001",
    "login_id": "user01",
    "display_name": "홍길동",
    "role": "user",
    "must_change_password": false
  },
  "access_expires_at": "2026-11-28 17:00:00"
}
```

| 응답 필드 | 설명 |
|---|---|
| `user.role` | `super_admin`·`mid_admin`·`admin`·`user` |
| `user.must_change_password` | true면 `PUT /api/v1/me/password/temporary`로 먼저 비밀번호를 바꿔야 함 |
| `access_expires_at` | 액세스 토큰 만료 시각(JWT `exp`와 같은 초) |

- 주요 오류: 400 `VALIDATION_ERROR`(항목 누락·빈 값·길이 초과. 로그인 시도로 세지 않음), 401 `INVALID_CREDENTIALS`(없는 아이디·틀린 비밀번호·잠김·비활성·삭제·다른 로그인 영역 계정 모두 같은 본문)

#### [5] 토큰 갱신 · `POST /api/v1/auth/refresh`

`refresh_token` 쿠키로 새 액세스·리프레시 토큰을 발급합니다(본문 없음). 사용자·관리자가 함께 씁니다.

- 응답 200 `RefreshResponse` `{"access_expires_at": "2026-11-28 21:00:00"}`와 새 `Set-Cookie` 2개
- 주요 오류: 401 `UNAUTHORIZED`(쿠키 없음·만료·폐기·이미 쓴 토큰 재사용). 이때 응답이 두 쿠키를 지웁니다. 재사용이면 그 토큰 묶음 전체를 폐기합니다.

#### [6] 로그아웃 · `POST /api/v1/auth/logout`

리프레시 쿠키 또는 액세스 토큰의 묶음 ID로 현재 로그인(토큰 묶음)을 폐기하고 두 쿠키를 지웁니다(본문 없음).

- 응답 204. 액세스 토큰이 만료됐거나 쿠키가 없어도, 여러 번 불러도 204입니다. 다른 기기의 로그인은 유지됩니다.

#### [7] 로그인 상태 조회 · `GET /api/v1/auth/me`

화면을 새로 열 때 로그인 여부와 역할을 확인합니다. 임시 비밀번호 상태에서도 부를 수 있습니다.

- 응답 200 `AuthSession`(로그인 응답과 같은 형태). `access_expires_at`은 이 요청에 실린 액세스 토큰의 만료 시각입니다.
- 주요 오류: 401 `UNAUTHORIZED`

#### [8] 내 메뉴·실행권 조회 · `GET /api/v1/auth/permissions`

역할이 접근할 수 있는 **활성 메뉴만** 정렬 순서대로 줍니다. 상위 메뉴가 비활성이면 하위 전체를 빼고, 볼 하위 메뉴가 없는 상위 메뉴도 뺍니다. 화면은 이 응답으로 사이드 메뉴와 버튼 노출을 정합니다. 임시 비밀번호 상태에서는 `{"menus": []}`입니다.

- 응답 200 `PermissionsResponse` `{menus: MenuNode[]}`
- `MenuNode`: `key`, `name`, `path?`(상위 메뉴는 null), `children`(하위 메뉴, 하위 메뉴 자신은 빈 배열), `actions`(이 역할이 가진 실행권, 상위·고정 메뉴는 빈 배열)

```json
{
  "menus": [
    {
      "key": "user_analysis", "name": "분석", "path": null, "actions": [],
      "children": [
        { "key": "dashboard", "name": "대시보드", "path": "/dashboard", "children": [], "actions": ["read"] },
        { "key": "bins", "name": "수거함", "path": "/bins", "children": [], "actions": ["read", "create"] }
      ]
    },
    {
      "key": "user_account", "name": "내 계정", "path": null, "actions": [],
      "children": [
        { "key": "my_profile", "name": "내 정보", "path": "/me", "children": [], "actions": [] },
        { "key": "my_password", "name": "비밀번호 변경", "path": "/me/password", "children": [], "actions": [] }
      ]
    }
  ]
}
```

### 4.2 내 정보

사용자 화면(`/me`)과 관리자 화면(`/admin/me`)이 같은 API를 씁니다. 대상은 항상 로그인한 본인입니다.

#### [9] 내 정보 조회 · `GET /api/v1/me`

- 응답 200 `MyProfile`

```json
{
  "login_id": "user01",
  "display_name": "홍길동",
  "email": "user01@example.com",
  "phone": null,
  "role": "user",
  "status": "active",
  "created_at": "2026-11-27 09:00:00",
  "registered_via": "self"
}
```

`status`는 `active`·`inactive`, `registered_via`는 `self`(직접 가입)·`admin`(관리자 등록)입니다. `email`·`phone`은 전체 값입니다.

#### [10] 내 정보 수정 · `PATCH /api/v1/me`

보낸 항목만 바꿉니다. 아이디·역할·상태는 바꿀 수 없습니다.

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `display_name` | string | | 1~50자(앞뒤 공백 제거). `null`은 400 |
| `email` | string | | 254자 이하. 본인 기존 주소는 중복 아님. `null`은 400 |
| `phone` | string? | | 숫자 10~11자리(공백·하이픈 제거). `null`·빈 값이면 삭제 |

- 응답 200 `MyProfile`
- 주요 오류: 400 `VALIDATION_ERROR`(`field`), 409 `DUPLICATE_EMAIL`(`field: email`)

#### [11] 비밀번호 변경 · `PUT /api/v1/me/password`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `current_password` | string | 필수 | 1~128자 |
| `new_password` | string | 필수 | 12~128자 |
| `new_password_confirm` | string | 필수 | `new_password`와 같아야 함 |

- 응답 204. 다른 기기의 로그인은 유지됩니다.
- 주요 오류: 400 `CURRENT_PASSWORD_MISMATCH`(`field: current_password`), 400 `VALIDATION_ERROR`(`field: new_password`·`new_password_confirm`)

#### [12] 임시 비밀번호 변경 · `PUT /api/v1/me/password/temporary`

관리자가 발급한 임시 비밀번호로 로그인한 회원이 새 비밀번호를 정합니다. 성공하면 변경 필요 표시를 지우고 **현재 로그인을 끝내며 두 쿠키를 지우므로**, 새 비밀번호로 다시 로그인합니다.

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `new_password` | string | 필수 | 12~128자. 임시 비밀번호와 달라야 함 |
| `new_password_confirm` | string | 필수 | `new_password`와 같아야 함 |

- 응답 204와 두 쿠키 삭제
- 주요 오류: 403 `PASSWORD_CHANGE_NOT_REQUIRED`(변경 필요 표시가 없는 회원), 400 `BAD_REQUEST`(임시 비밀번호와 같은 값, `field: new_password`), 400 `VALIDATION_ERROR`

**임시 비밀번호 흐름**: 관리자가 [50] 임시 비밀번호 발급 → 회원이 임시 비밀번호로 로그인(`user.must_change_password: true`) → [12]로 변경(204, 쿠키 삭제) → 새 비밀번호로 다시 로그인

### 4.3 대시보드

반영된 **현재 결과**(전처리 결과 관리에서 반영한 `bin_latest`·`bin_hourly`)만 읽어 KPI·구역별 상세·차트 데이터를 줍니다. 원본 CSV 테이블은 읽지 않습니다. 사용자 경로와 관리자 경로는 형식이 같고 데이터 범위만 다릅니다. 담당 구역 범위는 매 요청 DB에서 읽으므로 배정을 바꾸면 다음 요청부터 반영됩니다.

| 구분 | 사용자 경로 | 관리자 경로 |
|---|---|---|
| 권한 | `user` · `dashboard` read | 관리자 · `admin_dashboard` read |
| 데이터 범위 | 배정된 담당 구역(담당 밖 구역·수거함은 응답에 없음) | 전체 구역 |

#### [13] · [16] 대시보드 필터 · `GET /api/v1/dashboard/filters` · `GET /api/v1/admin/dashboard/filters`

- 응답 200 `DashboardFiltersResponse`

| 필드 | 설명 |
|---|---|
| `scope` | `all`(관리자) 또는 `assigned`(사용자) |
| `zones[]` | `{zone_id, zone_name}`, zone_id 순. 담당 구역이 없는 사용자는 빈 목록(화면은 '담당 구역이 없습니다') |
| `periods[]` | `{period_start, period_end, uploaded_at}`, 현재 결과가 있는 기간(시작 최신순). `uploaded_at`은 그 기간 현재 두 파일의 업로드 시각 중 늦은 값 |
| `default_period_start?` | 첫 화면 기본 기간: 가장 최근에 **반영한** 기간. 현재 결과가 없으면 null |

```json
{
  "scope": "all",
  "zones": [{ "zone_id": "PZ001", "zone_name": "금촌2동 행정복지센터" }],
  "periods": [
    { "period_start": "2026-11-29 00:00:00", "period_end": "2026-11-29 12:00:00", "uploaded_at": "2026-11-30 10:00:00" },
    { "period_start": "2026-11-28 00:00:00", "period_end": "2026-11-28 12:00:00", "uploaded_at": "2026-11-30 09:30:00" }
  ],
  "default_period_start": "2026-11-29 00:00:00"
}
```

#### [14] · [17] 대시보드 요약 · `POST /api/v1/dashboard/summary` · `POST /api/v1/admin/dashboard/summary`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `period_start` | string | 필수 | 기준 기간 시작(정시, `9999-12-31 11:00:00`까지) |
| `zone_id` | string? | | 구역 하나로 좁힘(정확히 일치). `null`·빈 값은 범위 전체 |

- 응답 200 `DashboardSummaryResponse` `{period_start, period_end, result?}`. 범위와 `zone_id` 조건의 최신 상태 행이 없으면(현재 결과가 없는 기간 포함) `result`는 null입니다.

| `result` 필드 | 설명 |
|---|---|
| `files[]` | `{result_type, file_name, uploaded_at}`, 그 기간 현재 파일(`bin_latest`, `bin_hourly` 순) |
| `bin_count` | 최신 상태 행 수 |
| `over_bin_count` | **KPI 1**: 경보 기준을 넘은 수거함 수(`is_over_threshold = 1`) |
| `unknown_bin_count` | 미확인 수거함 수(`is_over_threshold`가 빈 값. 0이나 정상으로 세지 않음) |
| `measurement_count` | 유효 관측 건수(시간대 집계 `measurement_count` 합) |
| `over_count` | **KPI 2**: 기간 내 초과 관측 건수(시간대 집계 `over_count` 합) |
| `over_rate_pct?` | `over_count / measurement_count × 100`(반올림 없음, 관측이 없으면 null) |
| `zones[]` | `{zone_id, zone_name}`과 위 지표 6개, zone_id 순. 구역 합계가 전체 값과 같음 |
| `bins[]` | `{bin_id, bin_name, zone_id, zone_name, threshold_pct}`, zone_id → bin_id 순(차트용 수거함 선택지) |

```json
{
  "period_start": "2026-11-28 00:00:00",
  "period_end": "2026-11-28 12:00:00",
  "result": {
    "files": [
      { "result_type": "bin_latest", "file_name": "bin_latest.xlsx", "uploaded_at": "2026-11-30 09:20:00" },
      { "result_type": "bin_hourly", "file_name": "bin_hourly.xlsx", "uploaded_at": "2026-11-30 09:30:00" }
    ],
    "bin_count": 120, "over_bin_count": 10, "unknown_bin_count": 12,
    "measurement_count": 393, "over_count": 21, "over_rate_pct": 5.343511450381679,
    "zones": [
      { "zone_id": "PZ001", "zone_name": "금촌2동 행정복지센터", "bin_count": 8, "over_bin_count": 0,
        "unknown_bin_count": 0, "measurement_count": 16, "over_count": 1, "over_rate_pct": 6.25 }
    ],
    "bins": [
      { "bin_id": "B001", "bin_name": "금촌2동 행정복지센터 실습 1호", "zone_id": "PZ001",
        "zone_name": "금촌2동 행정복지센터", "threshold_pct": 80 }
    ]
  }
}
```

- 두 기간 비교는 화면이 이 API를 두 기간으로 두 번 불러 계산합니다(별도 API 없음).
- 주요 오류: 400 `INVALID_DATETIME`(`field: period_start`), 400 `VALIDATION_ERROR`(정시가 아닌 `period_start`, 없거나 담당 구역 밖인 `zone_id`. 두 경우 같은 응답)

#### [15] · [18] 선택 수거함 시간대 차트 · `POST /api/v1/dashboard/bin-hourly` · `POST /api/v1/admin/dashboard/bin-hourly`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `period_start` | string | 필수 | 기준 기간 시작(정시) |
| `bin_id` | string | 필수 | 1~50자, 정확히 일치 |

- 응답 200 `DashboardBinHourlyResponse`: `bin`은 master(`raw_bins`) 값, `points`는 그 기간 현재 시간대 집계 행(hour_start 순)입니다. 관측이 없는 시간대는 행이 없고(0으로 채우지 않음), 현재 결과가 없는 기간은 `points: []`입니다.

```json
{
  "period_start": "2026-11-28 00:00:00",
  "period_end": "2026-11-28 12:00:00",
  "bin": { "bin_id": "B004", "bin_name": "금촌2동 행정복지센터 실습 4호", "zone_id": "PZ001",
           "zone_name": "금촌2동 행정복지센터", "threshold_pct": 90 },
  "points": [
    { "hour_start": "2026-11-28 01:00:00", "measurement_count": 1, "over_count": 0, "avg_fill_pct": 68.6 },
    { "hour_start": "2026-11-28 02:00:00", "measurement_count": 1, "over_count": 0, "avg_fill_pct": 67.16 },
    { "hour_start": "2026-11-28 09:00:00", "measurement_count": 1, "over_count": 0, "avg_fill_pct": 77.13 }
  ]
}
```

- 주요 오류: 400 `INVALID_DATETIME`, 400 `VALIDATION_ERROR`(없거나 담당 구역 밖인 `bin_id`, `field: bin_id`)

### 4.4 수거함·점검 요청

반영된 현재 결과의 최신 상태 행으로 수거함 목록과 상세를 주고, 사용자가 상세에서 수거 점검 요청을 등록합니다. 기간 본문·검증은 대시보드와 같습니다. 사용자·관리자 경로의 차이는 대시보드와 같습니다(권한 `bins`/`admin_bins` read).

#### [19] · [23] 수거함 목록 필터 · `GET /api/v1/bins/filters` · `GET /api/v1/admin/bins/filters`

- 응답 200 `BinFiltersResponse`: 대시보드 필터의 네 필드(`scope`, `zones`, `periods`, `default_period_start`)와 `bin_types`(범위 안 수거함 유형, 문자열 오름차순. 예: `["종이팩", "투명페트병"]`)

#### [20] · [24] 수거함 목록 · `POST /api/v1/bins/list` · `POST /api/v1/admin/bins/list`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `period_start` | string | 필수 | 기준 기간 시작(정시) |
| `zone_id` | string? | | 구역 하나(정확히 일치). `null`·빈 값은 범위 전체 |
| `bin_type` | string? | | 필터의 `bin_types` 값만 |
| `tab` | string | | `recommended`(기본, 수거 권장: 초과만)·`all`(초과·정상, 미확인 제외)·`unknown`(미확인만) |
| `status` | string? | | `over`·`normal`. `all` 탭에서만 적용 |
| `keyword` | string? | | 50자 이하. bin_id·bin_name 부분 일치(대소문자 무시) |
| `sort` | object? | | `{key, direction}`. `key`: `bin_id`·`bin_name`·`zone`·`fill_pct`·`excess_pct`·`measured_at`·`last_collected_at`, `direction`: `asc`·`desc`. null이면 bin_id asc |
| `page` | integer | | 기본 1. 마지막 쪽보다 크면 마지막 쪽으로 보정 |
| `size` | integer | | 10·20·50만(기본 20) |

- 정렬: `recommended` 탭은 `excess_pct desc → fill_pct desc → bin_id asc`로 고정합니다(`sort` 무시). `unknown` 탭은 `bin_id`·`bin_name`·`zone`·`last_collected_at`만 받습니다. null 값은 방향과 무관하게 맨 뒤이고, 동점은 bin_id asc입니다.
- 응답 200 `BinListResponse` `{period_start, period_end, result?}`. 범위·`zone_id`·`bin_type` 조건의 최신 상태 행이 없으면 `result`는 null입니다.

| `result` 필드 | 설명 |
|---|---|
| `files[]` | 그 기간 현재 파일(대시보드와 같음) |
| `counts` | `{recommended, all, unknown}`: 탭·status·정렬·페이지를 뺀 조건의 탭별 건수 |
| `items[]` | 수거함 행(아래) |
| `total`, `page`, `size` | 선택한 탭(과 status)의 건수, 보정된 페이지(total 0이면 1), 페이지 크기 |

수거함 행: `bin_id`, `bin_name`, `zone_id`, `zone_name`, `bin_type`, `fill_pct?`(최신 적재율 %), `threshold_pct`(경보 기준 %), `excess_pct?`(`fill_pct − threshold_pct`), `is_over_threshold?`(1 초과·0 정상·null 미확인), `measured_at?`, `last_collected_at?`, `has_open_request`(누구의 것이든 처리 중 점검 요청이 있음)

```json
{
  "period_start": "2026-11-28 00:00:00",
  "period_end": "2026-11-28 12:00:00",
  "result": {
    "files": [ ... ],
    "counts": { "recommended": 10, "all": 108, "unknown": 12 },
    "items": [
      { "bin_id": "B034", "bin_name": "운정1동 행정복지센터 실습 2호", "zone_id": "PZ005",
        "zone_name": "운정1동 행정복지센터", "bin_type": "종이팩", "fill_pct": 95.24, "threshold_pct": 75,
        "excess_pct": 20.24, "is_over_threshold": 1, "measured_at": "2026-11-28 08:39:27",
        "last_collected_at": "2026-11-28 04:03:42", "has_open_request": false }
    ],
    "total": 10, "page": 1, "size": 20
  }
}
```

- 주요 오류: 400 `INVALID_DATETIME`, 400 `VALIDATION_ERROR`(`field`: `period_start`·`zone_id`(없거나 범위 밖)·`bin_type`·`tab`·`status`·`keyword`·`sort`·`page`·`size`)

#### [21] · [25] 수거함 상세 · `POST /api/v1/bins/detail` · `POST /api/v1/admin/bins/detail`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `period_start` | string | 필수 | 기준 기간 시작(정시) |
| `bin_id` | string | 필수 | 1~50자, 정확히 일치 |

- 응답 200 `BinDetailResponse`

| 필드 | 설명 |
|---|---|
| `period_start`, `period_end` | 기준 기간 |
| `bin` | `{bin_id, bin_name, zone_id, zone_name, bin_type, threshold_pct}`(master 값) |
| `latest?` | `{fill_pct?, excess_pct?, is_over_threshold?, measured_at?, last_collected_at?}`. 그 기간 최신 상태 행이 없으면 null, 미확인 수거함은 객체 안 값이 null |
| `files[]`, `points[]` | 그 기간 현재 파일과 시간대 집계(대시보드 차트와 같은 형식, 없으면 `[]`) |
| `inspection` | `{has_open_request, my_requests[]}`. `my_requests`는 요청자 본인의 이 수거함 점검 요청(최신순, 형식은 [22] 응답). 관리자 경로는 항상 `[]` |

- 주요 오류: 400 `INVALID_DATETIME`·`VALIDATION_ERROR`, 404 `BIN_NOT_FOUND`(없거나 담당 구역 밖인 수거함, 같은 응답)

#### [22] 수거 점검 요청 등록 · `POST /api/v1/bins/inspection-requests`

사용자가 수거함 상세에서 점검을 요청합니다. 알림은 보내지 않습니다.

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `bin_id` | string | 필수 | 1~50자. master에 있고 담당 구역 안이어야 함 |
| `reason` | string | 필수 | 앞뒤 공백 제거 후 1~500자 |

- 응답 201 `InspectionRequestItem`

```json
{
  "request_id": "00000000-0000-7000-8000-000000000010",
  "bin_id": "B034",
  "reason": "<요청 사유>",
  "status": "received",
  "result": null,
  "result_reason": null,
  "created_at": "2026-11-28 13:05:00",
  "processed_at": null
}
```

- 주요 오류: 400 `VALIDATION_ERROR`(`field: reason`, 없거나 담당 구역 밖인 `field: bin_id`), 409 `INSPECTION_REQUEST_OPEN`(같은 수거함에 누구의 것이든 처리 중(`received`·`reviewing`) 요청이 있음. 수거함당 1건)

### 4.5 조치 요청 관리

관리자가 사용자의 점검 요청을 검색·확인하고 `received → reviewing → done | on_hold`로 처리합니다. 관리자는 담당 구역 제한 없이 전체 요청을 봅니다.

| 값 | 의미 |
|---|---|
| `status` | `received` 접수, `reviewing` 검토 중, `done` 완료, `on_hold` 보류. 처리 중 = `received`·`reviewing` |
| `result` | `collection_needed` 수거 필요, `site_check_needed` 현장 확인 필요, `on_hold` 보류 |

**처리 흐름**

1. 사용자: [22]로 요청 등록(`received`, `version` 1).
2. 관리자: [26] 목록 → [27] 상세에서 수거함 정보·최근 상태·이력과 `version`을 확인합니다.
3. 관리자: [28]로 `received → reviewing`, 다시 `reviewing → done` 또는 `on_hold`(결과·사유 필수). 바꿀 때마다 `version`이 1 오릅니다.
4. 사용자: 수거함 상세의 `my_requests`에서 결과를 확인합니다. 완료·보류 뒤에는 같은 수거함에 새 요청을 등록할 수 있습니다.

#### [26] 조치 요청 목록 · `POST /api/v1/admin/requests/list`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `status` | string? | | 위 상태 4개 중 하나. null이면 전체 |
| `keyword` | string? | | 50자 이하. 요청 대상 수거함의 bin_id·bin_name 부분 일치 |
| `page`, `size` | integer | | 공통 목록 규칙(1.7) |

- 정렬은 `created_at desc → request_id desc`로 고정입니다.
- 응답 200 `{items, total, page, size}`. 항목 `AdminInspectionRequestItem`:

| 필드 | 설명 |
|---|---|
| `request_id`, `bin_id`, `bin_name`, `zone_id`, `zone_name` | 요청 ID와 대상 수거함(`zone_id`는 요청 당시 구역) |
| `reason` | 요청 사유 |
| `status`, `result?`, `result_reason?` | 상태와 처리 결과·사유(처리 전 null) |
| `requester` | `{member_id, login_id, display_name}` 요청자 |
| `processed_by?`, `processed_at?` | 처리한 관리자와 시각(처리 전 null) |
| `created_at`, `updated_at` | 등록·마지막 변경 시각 |
| `version` | 동시 수정 검사 값(1부터). 상태 변경 때 보냄 |

#### [27] 조치 요청 상세 · `GET /api/v1/admin/requests/{request_id}`

- 경로: `request_id`(UUID)
- 응답 200 `AdminInspectionRequestDetail`: 목록 항목 필드에 아래를 더합니다.

| 필드 | 설명 |
|---|---|
| `bin` | `{bin_id, bin_name, zone_id, zone_name, bin_type, threshold_pct}`(현재 master 값) |
| `latest?` | 가장 최근에 반영한 기간의 이 수거함 최신 상태 `{period_start, period_end, fill_pct?, excess_pct?, is_over_threshold?, measured_at?, last_collected_at?}`. 없으면 null |
| `history[]` | `{action, from_status?, to_status, result?, reason?, version, actor, created_at}`, 오래된 것부터. `action`은 `CREATE`(사용자 등록)·`STATUS_CHANGE`(관리자 상태 변경) |

- 주요 오류: 400 `VALIDATION_ERROR`(UUID 형식 아님, `field: request_id`), 404 `INSPECTION_REQUEST_NOT_FOUND`

#### [28] 조치 요청 상태 변경 · `PUT /api/v1/admin/requests/{request_id}/status`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `status` | string | 필수 | `reviewing`·`done`·`on_hold`(`received`는 400) |
| `result` | string? | `done`·`on_hold`이면 필수 | `collection_needed`·`site_check_needed`·`on_hold`. `reviewing`이면 null(또는 생략) |
| `result_reason` | string? | `done`·`on_hold`이면 필수 | 앞뒤 공백 제거 후 1~500자. `reviewing`이면 null(또는 생략) |
| `version` | integer | 필수 | 조회한 요청의 `version`(1 이상 JSON 정수. 문자열·불리언·소수는 400) |

```json
{ "status": "done", "result": "collection_needed", "result_reason": "<처리 사유>", "version": 2 }
```

- 허용 전환: `received → reviewing`, `reviewing → done`, `reviewing → on_hold`만. `done`·`on_hold`는 마지막 상태입니다.
- 응답 200 `AdminInspectionRequestDetail`(바뀐 직후의 상세, `history`에 새 행 포함). 상태·결과·사유와 `processed_by`·`processed_at`을 기록하고 `version`을 1 올립니다.
- 판정 순서와 주요 오류: 400 `VALIDATION_ERROR`(본문·경로) → 404 `INSPECTION_REQUEST_NOT_FOUND` → 409 `INSPECTION_VERSION_CONFLICT`(보낸 `version`이 DB와 다름, 다른 관리자가 먼저 처리) → 409 `INSPECTION_INVALID_TRANSITION`(허용되지 않는 전환)
- 두 409는 본문에 판정 시점의 현재 요청 `current`(목록 항목 형식)를 더합니다(OpenAPI 스키마 `InspectionRequestConflictResponse`). 화면은 `current`로 최신 상태를 보여 주고 다시 시도하게 합니다.

```json
{
  "code": "INSPECTION_VERSION_CONFLICT",
  "message": "다른 관리자가 먼저 요청을 처리했습니다. 현재 상태를 확인한 뒤 다시 시도하세요.",
  "current": { "request_id": "...", "status": "done", "result": "collection_needed", "version": 3, "...": "..." }
}
```

### 4.6 전처리 결과 관리

관리자가 SYNCBOX 결과 파일 두 종류(`bin_latest`·`bin_hourly`)를 올려 검사·미리보기하고, 한 기간의 두 파일을 **한 트랜잭션으로** 현재 결과에 반영합니다. 묶음과 업로드는 요청자 본인 것만 다루며, 다른 관리자의 묶음·업로드는 404입니다.

**업로드·반영 흐름**

1. **첫 파일 업로드** [29]: `batch_id` 없이 `bin_latest` 파일을 올리면 서버가 파일에서 기준 기간(정시 시작, 12시간)을 읽어 새 대기 묶음을 만듭니다. 응답은 묶음 보기(`ready: false`, `missing: ["bin_hourly"]`)입니다.
2. **두 번째 파일 업로드** [29]: 받은 `batch_id`를 넣어 `bin_hourly`를 올립니다. 두 칸이 모두 차 있고 유효하면 `ready: true`입니다.
3. **오류 확인**: 행 오류가 있어도 업로드는 저장되고 `valid: false`입니다. 화면은 칸의 `errors`(처음 100건)를 보여 주고, 전체 오류는 [34] 오류 행 CSV로 받습니다. 파일을 고쳐 같은 `batch_id`·같은 `result_type`으로 다시 올리면 그 칸을 교체합니다.
4. **반영** [33]: `ready: true`인 묶음을 반영합니다. 서버가 두 파일을 다시 검사한 뒤 그 기간의 두 집계와 현재 파일 정보를 한 트랜잭션으로 바꿉니다. 다른 기간의 결과는 그대로입니다.
5. **확인** [35]·[36]·[37]: 현재 결과와 반영된 행을 조회합니다. 대시보드·수거함 화면도 이 결과를 읽습니다.
6. **취소·만료**: 반영하지 않을 묶음은 [32]로 취소합니다. 묶음은 생성 24시간 뒤 만료되며, 만료 뒤에는 조회·업로드·취소·반영이 404 `BATCH_NOT_FOUND`입니다.

**묶음 보기 `ResultBatchView`**([29]·[30]·[31]·[32]·[33]의 응답에 쓰임)

| 필드 | 설명 |
|---|---|
| `batch_id` | 묶음 ID(UUID) |
| `status` | `pending`·`cancelled`·`expired`·`applied`·`superseded` |
| `period_start`, `period_end` | 파일에서 읽은 기준 기간 |
| `created_at`, `expires_at` | 생성 시각, 만료 시각(생성 + 24시간) |
| `ready` | 대기 중이고 두 칸이 모두 유효함(반영 가능) |
| `missing[]` | 비어 있는 칸의 결과 종류 |
| `files.bin_latest?`, `files.bin_hourly?` | 칸별 업로드 정보(빈 칸은 null, 아래) |

칸별 업로드 `ResultUploadView`: `upload_id`(UUID v7), `result_type`, `pin_name`, `file_name`, `file_format`(`xlsx`·`csv`), `uploaded_at`, `exported_at?`(XLSX 문서 속성의 내보내기 시각, CSV면 null), `row_count`, `valid`, `error_count`, `errors[]`(처음 100건 `{row, field?, reason}`), `preview_rows[]`(데이터 앞 10행, 키는 헤더, 값은 정규화 문자열 또는 null), `same_as_active?`(그 기간·종류의 현재 업로드와 정규화 내용이 같은지, true면 반영 때 집계 행을 재사용)

#### [29] 결과 파일 업로드 · `POST /api/v1/admin/results/uploads`

요청은 `multipart/form-data`입니다.

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `file` | 파일 | 필수 | `.xlsx`(`result` 시트) 또는 UTF-8 `.csv`(BOM 허용). 크기·행 수 상한 없음 |
| `result_type` | string | 필수 | `bin_latest`·`bin_hourly` |
| `pin_name` | string | 필수 | SYNCBOX 출력 Pin 이름, 앞뒤 공백 제거 후 1~100자 |
| `batch_id` | string(UUID) | | 넣을 본인의 대기 묶음. 없으면 새 묶음을 만듦 |

첫 행 헤더는 결과 종류별로 순서까지 같아야 합니다.

| 결과 종류 | 헤더 |
|---|---|
| `bin_latest` | `period_start,period_end,zone_id,zone_name,bin_id,bin_name,bin_type,measured_at,last_collected_at,fill_pct,threshold_pct,is_over_threshold` |
| `bin_hourly` | `period_start,period_end,zone_id,zone_name,bin_id,bin_name,hour_start,measurement_count,over_count,avg_fill_pct` |

- 응답 201 `ResultBatchView`

```json
{
  "batch_id": "00000000-0000-7000-8000-000000000020",
  "status": "pending",
  "period_start": "2026-11-28 00:00:00",
  "period_end": "2026-11-28 12:00:00",
  "created_at": "2026-11-30 09:20:00",
  "expires_at": "2026-12-01 09:20:00",
  "ready": false,
  "missing": ["bin_hourly"],
  "files": {
    "bin_latest": {
      "upload_id": "00000000-0000-7000-8000-000000000021",
      "result_type": "bin_latest", "pin_name": "bin_latest", "file_name": "bin_latest.xlsx",
      "file_format": "xlsx", "uploaded_at": "2026-11-30 09:20:00", "exported_at": null,
      "row_count": 120, "valid": true, "error_count": 0, "errors": [],
      "preview_rows": [ { "period_start": "2026-11-28 00:00:00", "bin_id": "B001", "...": "..." } ],
      "same_as_active": null
    },
    "bin_hourly": null
  }
}
```

- 주요 오류(파일·기간 오류는 아무것도 저장하지 않음)

| 상태 | 코드 | 상황 |
|---|---|---|
| 400 | `UNSUPPORTED_FILE_TYPE`·`FILE_READ_ERROR`·`RESULT_SHEET_MISSING`·`INVALID_HEADER`·`EMPTY_FILE`·`FILE_TOO_LARGE` | 파일 수준 오류(`field: file`) |
| 400 | `INVALID_PERIOD` | 기준 기간이 비었거나, 행마다 다르거나, 정시 시작·12시간이 아님(`row`·`field`) |
| 400 | `PERIOD_MISMATCH` | `batch_id` 묶음의 기간과 파일의 기간이 다름(`row`·`field`) |
| 400 | `VALIDATION_ERROR` | `file`·`result_type`·`pin_name`·`batch_id` 입력 오류 |
| 404 | `BATCH_NOT_FOUND` | 없거나·다른 관리자의·대기 중이 아닌·만료된 `batch_id` |
| 429 | `RATE_LIMITED` | 같은 IP에서 새 묶음을 만드는 업로드(`batch_id` 없음)가 60초 안에 다시 옴. `Retry-After` 헤더에 남은 초(`UPLOAD_RATE_LIMIT_ENABLED=false`면 끔) |

#### [30] 내 대기 묶음 목록 · `GET /api/v1/admin/results/batches`

- 응답 200 `ResultBatchListResponse` `{batches: ResultBatchView[]}`: 본인의 만료 전 대기 묶음, 생성 최신순

#### [31] 묶음 보기 · `GET /api/v1/admin/results/batches/{batch_id}`

- 경로: `batch_id`(UUID)
- 응답 200 `ResultBatchView`. 본인의 대기·취소·반영·superseded 묶음을 만료 시각 전까지 볼 수 있습니다.
- 주요 오류: 404 `BATCH_NOT_FOUND`(없거나·다른 관리자의·만료된 묶음)

#### [32] 묶음 취소 · `POST /api/v1/admin/results/batches/{batch_id}/cancel`

본문 없이 부릅니다. 칸의 파일 내용을 지우고 묶음을 `cancelled`로 바꿉니다.

- 응답 200 `ResultBatchView`(`status: "cancelled"`)
- 주요 오류: 404 `BATCH_NOT_FOUND`(이미 취소한 묶음 포함)

#### [33] 묶음 반영 · `POST /api/v1/admin/results/batches/{batch_id}/apply`

본문 없이 부릅니다. 본인의 만료 전 대기 묶음만 반영합니다.

- 응답 200 `ResultApplyResponse`

| 필드 | 설명 |
|---|---|
| `outcome` | `applied`(하나 이상 새로 저장), `already_applied`(두 종류 모두 현재 결과와 같은 내용, '이미 반영됨'), `superseded`(같은 기간에 더 최신 묶음이 이미 반영되어 현재 결과를 바꾸지 않음) |
| `batch` | 반영 뒤의 묶음 보기 |
| `files[]` | `{result_type, reused}`(`bin_latest`·`bin_hourly` 순). `reused: true`면 같은 내용이라 집계 행을 그대로 두고 현재 파일 정보만 바꿈. `superseded`면 빈 목록 |

```json
{
  "outcome": "applied",
  "batch": { "batch_id": "00000000-0000-7000-8000-000000000020", "status": "applied", "...": "..." },
  "files": [
    { "result_type": "bin_latest", "reused": false },
    { "result_type": "bin_hourly", "reused": false }
  ]
}
```

- 주요 오류: 400 `BATCH_NOT_READY`(빈 칸이 있거나 오류가 있는 파일, 또는 반영 직전 다시 검사에서 오류. 아무것도 바꾸지 않음), 404 `BATCH_NOT_FOUND`, 409 `CONCURRENT_UPDATE`(같은 기간 반영이 겹침, 다시 시도)

#### [34] 오류 행 CSV 다운로드 · `GET /api/v1/admin/results/uploads/{upload_id}/errors.csv`

- 경로: `upload_id`(UUID, 묶음 보기의 칸에 있는 값)
- 응답 200 `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="<result_type>_errors_<upload_id>.csv"`
- UTF-8 BOM으로 시작하고(Excel에서 한글이 깨지지 않음) 줄 끝은 CRLF입니다. 헤더 `row,field,reason,value` 아래에 **모든** 오류(100건 제한 없음)를 파일 행 순서로 씁니다. 오류가 없으면 헤더 한 줄만 있습니다.
- `row`는 헤더를 1행으로 센 행 번호, `field`는 열 이름(열 개수 오류는 빈칸), `value`는 원래 값입니다. `=`·`+`·`-`·`@`·탭·CR로 시작하는 값은 앞에 `'`를 붙입니다(Excel 수식 주입 방지).

```csv
row,field,reason,value
5,fill_pct,<오류 사유>,120
```

- 주요 오류: 404 `NOT_FOUND`(없거나 본인 묶음의 업로드가 아님)

#### [35] 현재 결과 · `GET /api/v1/admin/results/active`

- 응답 200 `ActiveResultsResponse` `{periods[]}`, 기간 시작 최신순
- 기간 항목: `period_start`, `period_end`, `applied_at`(반영 시각), `uploaded_at`(두 현재 파일 중 늦은 업로드 시각), `files[]`(`{result_type, pin_name, file_name, file_format, uploaded_at, row_count}`, `bin_latest`·`bin_hourly` 순)
- 현재 파일만 보여 주며, 이전 업로드 목록·파일 다운로드는 없습니다.

#### [36] · [37] 반영된 결과 행 검색 · `POST /api/v1/admin/results/bin-latest/search` · `POST /api/v1/admin/results/bin-hourly/search`

두 API는 같은 본문을 씁니다.

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `period_start` | string | 필수 | 기준 기간 시작(정시) |
| `zone_id` | string? | | 정확히 일치(대소문자 구분), 빈 값은 조건 없음 |
| `bin_id` | string? | | 정확히 일치(대소문자 구분), 빈 값은 조건 없음 |
| `page`, `size` | integer | | 공통 목록 규칙(1.7) |

- 응답 200 `{items, total, page, size}`. 항목은 결과 헤더 열 전부입니다. 그 기간에 현재 결과가 없으면 `items: []`, `total: 0`입니다.
  - [36] `BinLatestItem`: `period_start`, `period_end`, `zone_id`, `zone_name`, `bin_id`, `bin_name`, `bin_type`, `measured_at?`, `last_collected_at?`, `fill_pct?`, `threshold_pct`, `is_over_threshold?`. 정렬 zone_id → bin_id
  - [37] `BinHourlyItem`: `period_start`, `period_end`, `zone_id`, `zone_name`, `bin_id`, `bin_name`, `hour_start`, `measurement_count`, `over_count`, `avg_fill_pct`. 정렬 zone_id → bin_id → hour_start
- 주요 오류: 400 `INVALID_DATETIME`, 400 `VALIDATION_ERROR`(정시가 아닌 `period_start`)

### 4.7 별도 데이터 관리·구역

원본 CSV(master·측정·수거)는 콘솔 명령으로 적재하고, 웹에서는 **조회만** 합니다. 원본 데이터 API 4개는 메뉴 `admin_raw_data` read로 검사합니다.

**검색 조건 공통 규칙**: ID·코드·분류(`bin_id`·`zone_id`·`bin_type`·`measurement_id`·`collection_id`)는 정확히 일치(대소문자 구분), 이름(`bin_name`·`zone_name`)은 부분 일치(대소문자 무시), 수치는 최소·최대를 포함하는 범위, 시각은 `시작 <= 값 < 종료`입니다. 모든 조건은 함께(AND) 적용하고, 문자열은 앞뒤 공백을 지운 뒤 빈 값이면 조건 없음입니다. 검색 항목에는 원본 열과 출처(`file_name` 입력 파일명, `source_row` 헤더를 1행으로 센 CSV 줄 번호, `loaded_at` 적재 시각)가 함께 나옵니다.

#### [38] 원본 파일 목록 · `GET /api/v1/admin/raw-data/files`

- 응답 200 `RawDataFilesResponse` `{files[]}`(master·measurements·collections 순)

| 필드 | 설명 |
|---|---|
| `kind` | `master`·`measurements`·`collections` |
| `table` | `raw_bins`·`raw_bin_measurements`·`raw_bin_collections` |
| `headers[]` | CSV 헤더(순서대로) |
| `row_count` | 테이블의 원본 행 수 |
| `last_loaded_at?` | 마지막 적재 시각(적재 전이면 null) |
| `loads[]` | 적재 기록(최신순) `{id, file_name, loaded_at, total_rows, inserted, duplicates, conflicts, errors}` |

#### [39] master 원본 검색 · `POST /api/v1/admin/raw-data/bins/search`

| 필드 | 타입 | 규칙 |
|---|---|---|
| `loaded_from`, `loaded_to` | string? | 적재 시각 범위(master는 업무 날짜가 없어 적재 시각으로 거름) |
| `bin_id`, `zone_id`, `bin_type` | string? | 정확히 일치(50자 이하) |
| `bin_name`, `zone_name` | string? | 부분 일치(100자 이하) |
| `threshold_min`, `threshold_max` | number? | 경보 기준 범위(포함) |
| `page`, `size` | integer | 공통 목록 규칙 |

- 응답 200 `{items, total, page, size}`, 항목 `{bin_id, bin_name, zone_id, zone_name, bin_type, threshold_pct, file_name, source_row, loaded_at}`, bin_id 오름차순

#### [40] 측정 원본 검색 · `POST /api/v1/admin/raw-data/measurements/search`

| 필드 | 타입 | 규칙 |
|---|---|---|
| `measured_from`, `measured_to` | string? | 측정 시각 범위 |
| `measurement_id`, `bin_id` | string? | 정확히 일치(50자 이하) |
| `fill_min`, `fill_max` | number? | 적재율 범위(포함) |
| `page`, `size` | integer | 공통 목록 규칙 |

- 응답 200 `{items, total, page, size}`, 항목 `{measurement_id, bin_id, measured_at, fill_pct, file_name, source_row, loaded_at}`, 측정 시각 최신순(같으면 measurement_id 오름차순)

#### [41] 수거 원본 검색 · `POST /api/v1/admin/raw-data/collections/search`

| 필드 | 타입 | 규칙 |
|---|---|---|
| `collected_from`, `collected_to` | string? | 수거 시각 범위 |
| `collection_id`, `bin_id` | string? | 정확히 일치(50자 이하) |
| `page`, `size` | integer | 공통 목록 규칙 |

- 응답 200 `{items, total, page, size}`, 항목 `{collection_id, bin_id, collected_at, file_name, source_row, loaded_at}`, 수거 시각 최신순(같으면 collection_id 오름차순)
- [39]~[41] 주요 오류: 400 `INVALID_DATETIME`(예: `"measured_from": "2026-11-28"`), 400 `INVALID_RANGE`(시작 >= 종료, `field`: 종료 쪽), 400 `INVALID_NUMBER_RANGE`(최소 > 최대, `field`: 최대 쪽)

#### [42] 구역 목록 · `GET /api/v1/admin/zones`

관리자 3역할이면 메뉴 권한 없이 씁니다(담당 구역 배정 화면·필터의 선택지).

- 응답 200 `ZoneListResponse` `{zones: [{zone_id, zone_name, bin_count}]}`(master 기준, zone_id 순). 이름이 같은 구역도 zone_id로 나눠 그대로 줍니다.

### 4.8 회원 관리

메뉴 `admin_members`의 기능 실행권을 매 요청 확인합니다. 조회(검색·상세·이력·담당 구역 조회)는 read 권한만 있으면 모든 회원을 보고, 항목의 `manageable`이 요청자가 그 회원을 바꿀 수 있는지 알려 줍니다. 바꾸는 API는 대상 회원의 역할이 요청자보다 낮을 때만 되고(1.3), 동급·상위·본인은 403입니다(본인 정보는 `/api/v1/me`에서 바꿈).

**회원 상세 `AdminMemberDetail`**([44]~[46]·[48]·[49]의 응답): `id`, `login_id`, `display_name`, `email`(전체 값), `phone?`(전체 값, 숫자만), `role`, `status`, `registered_via`, `created_at`, `updated_at`, `must_change_password`, `locked`(지금 로그인 잠금 중인지), `manageable`

**바꾸는 API의 검사 순서**: 없거나 삭제된 회원 404 `NOT_FOUND` → 마지막 활성 최고관리자 409 `LAST_SUPER_ADMIN`(상태·삭제·역할 변경) → 관리 가능 대상이 아님 403 `FORBIDDEN` → 같은 값이면 변경·이력 없이 200

#### [43] 회원 검색 · `POST /api/v1/admin/members/search`

| 필드 | 타입 | 규칙 |
|---|---|---|
| `keyword` | string? | 100자 이하. 아이디·표시 이름 부분 일치(대소문자 무시) |
| `role` | string? | `super_admin`·`mid_admin`·`admin`·`user` |
| `status` | string? | `active`·`inactive` |
| `page`, `size` | integer | 공통 목록 규칙 |

- 응답 200 `{items, total, page, size}`. 삭제된 회원은 빠지고 가입일 최신순입니다.
- 항목 `AdminMemberItem`: `id`, `login_id`, `display_name`, `email`, `phone?`, `role`, `status`, `registered_via`, `created_at`, `manageable`. 목록의 이메일·휴대전화는 **가린 값**입니다.

```json
{
  "items": [
    { "id": "00000000-0000-7000-8000-000000000001", "login_id": "user01", "display_name": "홍길동",
      "email": "us***@example.com", "phone": "010****0000", "role": "user", "status": "active",
      "registered_via": "self", "created_at": "2026-11-27 09:00:00", "manageable": true }
  ],
  "total": 1, "page": 1, "size": 20
}
```

#### [44] 신규 회원 등록 · `POST /api/v1/admin/members`

- 본문: 회원 가입([2])과 같은 6개 필드와 규칙(`login_id`, `display_name`, `email`, `phone?`, `password`, `password_confirm`)
- 역할 `user`·등록 경로 `admin`·활성으로 만듭니다. 등록된 회원은 사용자 로그인을 씁니다.
- 응답 201 `AdminMemberDetail`
- 주요 오류: 400 `VALIDATION_ERROR`, 409 `DUPLICATE_LOGIN_ID`·`DUPLICATE_EMAIL`

#### [45] 회원 상세 · `GET /api/v1/admin/members/{member_id}`

- 경로: `member_id`(UUID)
- 응답 200 `AdminMemberDetail`(이메일·휴대전화 전체 값)
- 주요 오류: 400 `VALIDATION_ERROR`(`field: member_id`), 404 `NOT_FOUND`(없거나 삭제된 회원)

#### [46] 회원 정보 수정 · `PATCH /api/v1/admin/members/{member_id}`

- 본문: 내 정보 수정([10])과 같은 `display_name`·`email`·`phone?`(보낸 항목만, `phone`이 `null`·빈 값이면 삭제)
- 응답 200 `AdminMemberDetail`
- 주요 오류: 403 `FORBIDDEN`(관리 대상 아님), 404 `NOT_FOUND`, 409 `DUPLICATE_EMAIL`

#### [47] 회원 삭제 · `DELETE /api/v1/admin/members/{member_id}`

소프트 삭제(삭제 시각만 기록)이고, 그 회원의 모든 로그인을 폐기합니다. 이후 상세·변경은 404, 검색에서 빠지고, 로그인은 401 `INVALID_CREDENTIALS`입니다.

- 응답 204
- 주요 오류: 403 `FORBIDDEN`, 404 `NOT_FOUND`(이미 삭제한 회원 포함), 409 `LAST_SUPER_ADMIN`

#### [48] 회원 활성·비활성 · `PUT /api/v1/admin/members/{member_id}/status`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `status` | string | 필수 | `active` 활성화, `inactive` 비활성화 |

- 비활성화하면 그 회원의 모든 로그인을 폐기해 남은 토큰이 다음 요청부터 401이고, 로그인도 401 `INVALID_CREDENTIALS`입니다.
- 응답 200 `AdminMemberDetail`(같은 상태면 변경 없이 200)
- 주요 오류: 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `LAST_SUPER_ADMIN`

#### [49] 회원 역할 변경 · `PUT /api/v1/admin/members/{member_id}/role`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `role` | string | 필수 | `mid_admin`·`admin`·`user` 중 요청자보다 낮은 역할(`super_admin`은 400) |

- 현재 역할과 새 역할이 모두 요청자보다 낮아야 합니다. 로그인은 유지된 채 다음 요청부터 새 역할의 메뉴·권한이 적용됩니다. 사용자를 관리자 역할로 바꾸면 담당 구역을 모두 해제합니다.
- 응답 200 `AdminMemberDetail`(같은 역할이면 변경 없이 200)
- 주요 오류: 400 `ROLE_NOT_ASSIGNABLE`(`field: role`), 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `LAST_SUPER_ADMIN`

#### [50] 임시 비밀번호 발급 · `POST /api/v1/admin/members/{member_id}/temporary-password`

본문 없이 부릅니다. 임시 비밀번호를 만들어 **한 번만** 보여 주고(DB에는 해시만 저장, 이력·로그에도 남기지 않음), 변경 필요 표시를 켜고 로그인 잠금을 풀어 줍니다.

- 응답 200 `TemporaryPasswordResponse` `{"temporary_password": "<임시 비밀번호>"}`. 16자이며 헷갈리는 문자(`0`·`O`·`o`·`1`·`l`·`I`)가 없습니다. `Cache-Control: no-store` 헤더가 붙습니다.
- 그 회원은 임시 비밀번호로 로그인한 뒤 [12]로 바꿔야 다른 API를 씁니다(기존 로그인도 다음 요청부터 같은 제한).
- 주요 오류: 403 `FORBIDDEN`, 404 `NOT_FOUND`

#### [51] 회원 이력 · `POST /api/v1/admin/members/{member_id}/history`

- 본문: `{page, size}`(공통 목록 규칙)
- 응답 200 `{items, total, page, size}`, 최신순. 삭제된 회원의 이력도 조회합니다.
- 항목 `MemberHistoryItem`: `id`, `action`, `changed_fields[]`(바뀐 항목 이름, 값은 없음), `previous_role?`·`new_role?`(역할 변경만), `added_zone_ids[]`·`removed_zone_ids[]`(담당 구역 배정만), `changed_by_login_id?`·`changed_by_display_name?`(콘솔 시드는 null), `changed_at`
- `action` 값: `signup`, `create_super_admin`, `update_profile`, `change_password`, `change_temporary_password`, `admin_create`, `admin_update_profile`, `activate`, `deactivate`, `change_role`, `delete`, `issue_temporary_password`, `assign_zones`
- 주요 오류: 404 `NOT_FOUND`(없는 ID)

#### [52] 회원 담당 구역 조회 · `GET /api/v1/admin/members/{member_id}/zones`

- 응답 200 `MemberZonesResponse` `{zones: [{zone_id, zone_name}]}`(zone_id 순)
- 주요 오류: 404 `NOT_FOUND`(없거나 삭제된 회원)

#### [53] 회원 담당 구역 전체 교체 · `PUT /api/v1/admin/members/{member_id}/zones`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `zone_ids` | string[] | 필수 | 배정할 zone_id 전체. 빈 배열이면 모두 해제. 중복·master에 없는 값은 400 |

- 담당 구역은 `user` 역할 회원에게만 둡니다(관리자 역할은 늘 전체 구역). 바뀌면 이력 `assign_zones`를 남기고, 사용자 화면의 데이터 범위가 다음 요청부터 바뀝니다.
- 응답 200 `MemberZonesResponse`(같은 구성이면 변경 없이 200)
- 검사 순서와 주요 오류: 404 `NOT_FOUND` → 403 `FORBIDDEN` → 400 `ZONE_ASSIGNMENT_NOT_ALLOWED`(관리자 역할 대상) → 400 `VALIDATION_ERROR`(`field: zone_ids`)

### 4.9 권한·메뉴 관리

권한은 역할 단위로만 줍니다. [54]~[61]은 메뉴 `admin_permissions`(read·update), [62]·[63]은 최고관리자 역할로 검사합니다. 권한 부여·회수, 위임 생성·변경, 메뉴 설정 변경은 모두 이력에 1건씩 남고, 거부되면 아무것도 저장하지 않습니다.

#### [54] 역할 목록 · `GET /api/v1/admin/permissions/roles`

- 응답 200 `RoleListResponse` `{roles: [{role, name, manageable}]}`(역할 4개, 상위 역할부터). `manageable`은 요청자가 그 역할의 권한을 바꿀 수 있는지(요청자보다 낮고, 최고관리자이거나 그 역할을 대상으로 한 유효한 위임이 있음)입니다.

#### [55] 역할의 메뉴별 권한 · `GET /api/v1/admin/permissions/roles/{role}`

- 경로: `role`(`super_admin`·`mid_admin`·`admin`·`user`, 그 밖은 404)
- 응답 200 `RolePermissionsResponse` `{role, name, area, manageable, menus[]}`. `area`는 그 역할이 쓰는 메뉴 영역(`user`·`admin`)이고, 그 영역의 메뉴만 보냅니다.
- 메뉴 항목 `RoleMenuPermission`: `key`, `name`, `path?`, `is_active`, `is_fixed`, `access?`(`{granted, editable}`, 상위 메뉴는 null), `actions[]`(`{action, granted, editable}`, 메뉴의 사용 가능한 기능마다 한 칸), `children[]`. `editable`은 요청자가 그 칸을 바꿀 수 있는지입니다.
- 주요 오류: 404 `NOT_FOUND`(없는 역할)

#### [56] · [57] 접근권·실행권 부여·회수 · `PUT /api/v1/admin/permissions/roles/{role}/menus/{menu_key}/access` · `PUT /api/v1/admin/permissions/roles/{role}/menus/{menu_key}/actions/{action}`

- 경로: `role`, `menu_key`(없으면 404), [57]은 `action`(기능 7개 중 하나)
- 본문 `GrantRequest`: `{"granted": true}`(true 부여, false 회수)
- 응답 200 `PermissionChangeResponse`. 같은 값이면 변경·이력 없이 `changed: false`입니다.

```json
{ "role": "admin", "menu_key": "admin_results", "scope": "apply", "granted": true, "changed": true }
```

`scope`는 `access`(메뉴 접근) 또는 기능 이름입니다. 메뉴 접근을 회수하면 실행권이 남아 있어도 그 메뉴의 API가 막힙니다.

- 주요 오류: 400 `MENU_FIXED`·`PARENT_MENU_NOT_ASSIGNABLE`·`MENU_AREA_MISMATCH`·`ACTION_NOT_AVAILABLE`, 403 `FORBIDDEN`(대상 역할이 요청자보다 낮지 않거나 위임 범위 밖), 404 `NOT_FOUND`(없는 역할·메뉴)

#### [58] 위임 검색 · `POST /api/v1/admin/permissions/delegations/search`

| 필드 | 타입 | 규칙 |
|---|---|---|
| `grantee_role` | string? | 위임받는 역할 |
| `target_role` | string? | 관리 대상 역할 |
| `menu_key` | string? | 50자 이하 |
| `is_active` | boolean? | 유효 여부 |
| `page`, `size` | integer | 공통 목록 규칙 |

- 응답 200 `{items, total, page, size}`. 항목 `DelegationItem`: `id`, `grantee_role`, `target_role`, `menu_key`, `menu_name`, `scope`, `is_active`, `changed_by_login_id?`·`changed_by_display_name?`(시드는 null), `changed_at`

#### [59] 위임 생성 · `POST /api/v1/admin/permissions/delegations`

| 필드 | 타입 | 필수 | 규칙 |
|---|---|---|---|
| `grantee_role` | string | 필수 | 위임받는 역할(요청자보다 낮고 `user`가 아님) |
| `target_role` | string | 필수 | 관리 대상 역할(위임받는 역할보다 낮음) |
| `menu_key` | string | 필수 | 1~50자 |
| `scope` | string | 필수 | `access` 또는 기능 이름 |

- 최고관리자는 자유롭게, 중간관리자는 자기 위임 범위 안에서만 위임합니다. 일반 관리자는 위임을 만들거나 바꿀 수 없습니다(403).
- 응답 201 `DelegationItem`
- 주요 오류: 400 `INVALID_DELEGATION`(`field: grantee_role`·`target_role`), 400 `MENU_FIXED`·`PARENT_MENU_NOT_ASSIGNABLE`·`MENU_AREA_MISMATCH`·`ACTION_NOT_AVAILABLE`, 403 `FORBIDDEN`, 404 `NOT_FOUND`(없는 메뉴), 409 `DUPLICATE_DELEGATION`

#### [60] 위임 유효 여부 변경 · `PATCH /api/v1/admin/permissions/delegations/{delegation_id}`

- 경로: `delegation_id`(UUID)
- 본문: `{"is_active": false}`
- 끄면 위임받은 역할은 다음 요청부터 그 범위를 바꿀 수 없지만, 이미 바꾼 권한은 그대로입니다.
- 응답 200 `DelegationItem`
- 주요 오류: 403 `FORBIDDEN`, 404 `NOT_FOUND`(없는 위임)

#### [61] 권한 변경 이력 검색 · `POST /api/v1/admin/permissions/history/search`

| 필드 | 타입 | 규칙 |
|---|---|---|
| `role` | string? | 대상 역할 |
| `menu_key` | string? | 50자 이하 |
| `kind` | string? | `permission`(권한)·`menu`(메뉴 설정)·`delegation`(위임) |
| `changed_from`, `changed_to` | string? | 변경 시각 범위(`changed_from <= 시각 < changed_to`) |
| `page`, `size` | integer | 공통 목록 규칙 |

- 응답 200 `{items, total, page, size}`, 최신순. 항목 `PermissionHistoryItem`: `id`, `kind`, `role?`, `target_role?`(위임만), `menu_key?`, `menu_name?`, `scope?`, `granted?`, `before?`·`after?`(바뀐 항목의 변경 전후 값), `changed_by_login_id?`, `changed_by_display_name?`, `changed_at`
- 주요 오류: 400 `INVALID_DATETIME`, 400 `INVALID_RANGE`

#### [62] 메뉴 전체 트리 · `GET /api/v1/admin/menus`

최고관리자만 씁니다(그 밖은 403).

- 응답 200 `AdminMenuTree` `{menus[]}`(사용자 영역 다음 관리자 영역, 각각 정렬 순서)
- 메뉴 항목 `AdminMenuNode`: `key`, `name`, `path?`, `area`(`user`·`admin`), `sort_order`, `is_active`, `is_fixed`, `available_actions[]`, `children[]`

#### [63] 메뉴 설정 변경 · `PATCH /api/v1/admin/menus/{menu_key}`

최고관리자만 씁니다. 메뉴 키·구조는 코드가 정하므로 이름·순서·활성 여부만 바꿉니다(메뉴 추가·삭제 없음).

| 필드 | 타입 | 규칙 |
|---|---|---|
| `name` | string? | 앞뒤 공백 제거 후 1~50자 |
| `sort_order` | integer? | 0 이상 |
| `is_active` | boolean? | 고정 메뉴는 `false` 불가 |

- 응답 200 `AdminMenuNode`
- 메뉴 권한이 아니라 역할로만 막으므로, 권한·메뉴 관리 메뉴를 꺼도 최고관리자는 다시 켤 수 있습니다.
- 주요 오류: 400 `MENU_FIXED`(`field: is_active`), 403 `FORBIDDEN`(최고관리자 아님), 404 `NOT_FOUND`(없는 메뉴)

---

## 5. 전체 스키마 확인

이 문서는 화면·연동에 필요한 필드 위주로 정리했습니다. 모든 요청·응답 스키마(필드 설명, 길이 제한, 열거값)는 아래에서 확인합니다.

- 서버를 실행한 뒤 Swagger UI `http://localhost:8000/docs` 또는 OpenAPI JSON `http://localhost:8000/openapi.json`
- 저장소의 OpenAPI 스냅숏 [`frontend/openapi.json`](../frontend/openapi.json). 백엔드 코드가 바뀌면 프런트엔드에서 `npm run api:export`(서버를 띄우지 않고 `backend`의 `create_app().openapi()`를 읽음)로 다시 내보내고, `npm run api:check`로 생성 타입(`src/api/generated/schema.ts`)이 이 파일과 맞는지 검사합니다.
- 오류 코드 원본: `backend/app/core/errors.py`의 `ERROR_CATALOG`
- 메뉴 키·기능·기본 권한 원본: `backend/app/permissions/catalog.py`
