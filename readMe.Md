# 재활용 수거함 수거 우선순위 웹앱

SYNCBOX에서 집계한 결과(`bin_latest`·`bin_hourly`)를 관리자가 업로드·반영하면, 초과 수거함과 구역·시간대별 적재율을 보여 주고 점검 요청을 처리하는 웹앱입니다.

| 서버 | 폴더 | 주소 |
|---|---|---|
| 백엔드 (FastAPI) | `backend/` | http://localhost:8000 (API 기본 주소, 경로는 `/api/v1/…`) |
| 프런트엔드 (React) | `frontend/` | http://localhost:5173 |

두 서버는 별도 터미널에서 따로 실행합니다. 날짜·시간은 모두 한국시간(KST)입니다.

### 처음 실행 순서

1. 백엔드: [의존성 설치](#1-의존성-설치) → [`.env` 작성](#2-env-작성) → [MariaDB 준비](#3-mariadb-스키마앱-계정-준비) → [마이그레이션](#4-마이그레이션) → [시드·최초 최고관리자 생성](#최초-관리자-생성) → [샘플 CSV 적재](#샘플-csv-적재) → [실행](#5-실행)
2. 프런트엔드: `frontend/`에서 `npm ci` → `frontend/.env`에 `VITE_API_MOCK=false` → `npm run dev`([프런트엔드](#프런트엔드-react))
3. 관리자 로그인(http://localhost:5173/admin/login) → 전처리 결과 관리에서 `재활용_수거_우선순위/SYNCBOX_결과/`의 `bin_latest`·`bin_hourly` 파일을 올리고 반영 → 대시보드·수거함 화면 확인

### 제출 문서

| 문서 | 파일 |
|---|---|
| 요구사항 정의서 | [docs/요구사항_정의서.md](docs/요구사항_정의서.md) |
| API 명세서 | [docs/API_명세서.md](docs/API_명세서.md) |
| 테이블 정의서 | [docs/테이블_정의서.md](docs/테이블_정의서.md) |
| 아키텍처 구성도 | [docs/아키텍처_구성도.md](docs/아키텍처_구성도.md) |
| SYNCBOX 결과 CSV | `재활용_수거_우선순위/SYNCBOX_결과/<기간>/bin_latest.csv`·`bin_hourly.csv`(같은 이름의 `.xlsx`는 `tools/csv_to_xlsx.py`로 변환한 업로드용 파일) |
| SYNCBOX 화면 캡처 | PROJECT Pin 결과 [bin_latest](docs/images/syncbox-pin-bin_latest.png)·[bin_hourly](docs/images/syncbox-pin-bin_hourly.png), [REPORT 대시보드](docs/images/syncbox-report.png). 세 캡처 모두 `2026-11-29_00-12` 기간의 CSV와 같은 결과입니다(120행·306행, 현재 초과 9개, 초과 관측률 8.75%). |

---

## 백엔드 (FastAPI)

### 사전 요구

- [uv](https://docs.astral.sh/uv/getting-started/installation/) — Python 패키지·가상환경 관리
- Python 3.12 — `backend/.python-version`에 고정되어 있어, PC에 Python 3.12가 없으면 `uv`가 자동으로 내려받습니다.
- MariaDB 10 이상 — 로컬 `127.0.0.1:3306`. 관리자 접속(예: OS 계정 unix socket, `root`)이 가능해야 합니다.

아래 명령은 모두 `backend/` 폴더에서 실행합니다.

```bash
cd backend
```

### 1. 의존성 설치

```bash
uv sync
```

### 2. `.env` 작성

설정은 환경 변수와 `backend/.env`에서 읽습니다(환경 변수가 우선). `.env`는 Git에 올리지 않고, `.env.example`에는 변수명과 자리표시자만 있습니다.

```bash
uv run python scripts/init_env.py      # .env.example의 <...>를 무작위 값으로 채운 .env 생성(이미 있으면 그대로 둠)
```

직접 쓰려면 `.env.example`을 `.env`로 복사하고 `<...>` 자리를 채웁니다.

| 변수 | 설명 | 기본값 |
|---|---|---|
| `DATABASE_URL` | 개발 DB. `mariadb+pymysql://<계정>:<비밀번호>@127.0.0.1:3306/recycle?charset=utf8mb4` | 필수 |
| `TEST_DATABASE_URL` | 테스트 DB. DB명이 `_test`로 끝나야 합니다(예: `recycle_test`). | 필수 |
| `JWT_SECRET_KEY` | JWT 서명 키(32자 이상) | 필수 |
| `PII_ENCRYPTION_KEY` | 이메일·휴대전화 암호화 키(Fernet 형식, 32자 이상) | 필수 |
| `EMAIL_HMAC_KEY` | 이메일 중복 검사용 HMAC 키(32자 이상) | 필수 |
| `CORS_ALLOW_ORIGINS` | 허용 출처(쉼표 구분, `*` 불가) | `http://localhost:5173` |
| `UPLOAD_RATE_LIMIT_ENABLED` | 결과 업로드 요청 횟수 제한(같은 IP에서 새 묶음 업로드 60초에 1번, 시연 중에는 `false`, [전처리 결과 업로드](#전처리-결과-업로드검사미리보기대기-묶음) 참고) | `true` |
| `LOG_FILE` | 파일 로그 경로(상대 경로는 `backend/` 기준) | `logs/app.log` |
| `LOG_LEVEL` | 로그 수준 | `INFO` |
| `SCHEDULER_ENABLED` | 앱 안 주기 작업 스케줄러 | `true` |

DB 비밀번호에는 영문·숫자·`_`·`-`만 쓰고 16자 이상으로 합니다(`init_env.py`가 그렇게 만듭니다).

### 3. MariaDB 스키마·앱 계정 준비

`.env`의 두 URL을 읽어 개발 스키마 `recycle`, 테스트 스키마 `recycle_test`(둘 다 `utf8mb4` + `utf8mb4_unicode_ci`)와 앱 계정(`recycle_app@localhost`, `recycle_app@127.0.0.1`)을 만듭니다. 앱 계정에는 두 스키마 권한만 줍니다. 여러 번 실행해도 안전하며, 다시 실행하면 비밀번호와 권한을 `.env`에 맞춥니다.

```bash
# mariadb 클라이언트가 PATH에 있고 OS 계정으로 관리자 접속(unix socket)이 되는 경우
uv run python scripts/setup_local_db.py

# Homebrew mariadb@12.3처럼 클라이언트가 PATH에 없는 경우
uv run python scripts/setup_local_db.py --mariadb /opt/homebrew/opt/mariadb@12.3/bin/mariadb

# root 비밀번호로 접속하는 경우(Windows 포함)
uv run python scripts/setup_local_db.py --admin-args "-u root -p"

# 실행할 SQL만 확인(비밀번호는 가림)
uv run python scripts/setup_local_db.py --dry-run
```

- 비밀번호는 `.env`의 URL에서 읽고, `--password` 인자나 `RECYCLE_DB_PASSWORD` 환경 변수로 바꿀 수 있습니다. SQL은 표준 입력으로 넘기므로 비밀번호가 명령줄에 남지 않고, 화면 출력·오류 메시지에서는 비밀번호를 가립니다.
- 준비 스크립트를 SQL·쉘이 아니라 Python으로 둔 이유: Windows(쉘 없음)에서도 같은 명령으로 실행하고, `.env`의 URL에서 계정·DB명·비밀번호를 읽어 검사한 뒤 SQL을 만들어 비밀번호를 저장소의 SQL 파일이나 명령줄에 두지 않기 위해서입니다. 실행할 SQL은 `--dry-run`으로 확인할 수 있습니다.
- MariaDB 기본 설치는 `PUBLIC` 역할에 `test` 스키마 권한을 주므로 모든 계정이 `test`에 접근할 수 있습니다(앱 계정의 `SHOW GRANTS`에는 나오지 않음). 막으려면 `REVOKE ALL PRIVILEGES ON test.* FROM PUBLIC;`(및 `` `test\_%`.* ``)을 실행하거나 `mariadb-secure-installation`으로 테스트 DB를 지웁니다(서버 전체 설정이므로 스크립트는 건드리지 않음).
- 확인: `SELECT SCHEMA_NAME, DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN ('recycle','recycle_test');`, `SHOW GRANTS FOR 'recycle_app'@'localhost';`

### 4. 마이그레이션

```bash
uv run alembic upgrade head
```

스키마 변경은 Alembic으로만 합니다. 새 리비전: `uv run alembic revision --autogenerate --rev-id 0003 -m "설명"`(모델은 `app/models.py`에서 import해야 인식됩니다). 새 리비전 파일은 `ruff check --fix`와 `ruff format`을 자동으로 거칩니다(쓰지 않는 import 제거). 모델과 마이그레이션이 같은지는 `uv run alembic check`로 확인합니다.

마이그레이션 뒤에는 시드(역할·메뉴·기본 권한·기본 위임)와 최초 최고관리자를 만듭니다([최초 관리자 생성](#최초-관리자-생성과-샘플-csv-적재) 참고).

### 5. 실행

```bash
# macOS·Linux (gunicorn + uvicorn 워커 2개)
uv run gunicorn main:app -k uvicorn_worker.UvicornWorker -w 2 -b localhost:8000

# Windows (gunicorn이 Windows에서 실행되지 않음)
uv run uvicorn main:app --host localhost --port 8000
```

| 주소 | 내용 |
|---|---|
| http://localhost:8000/api/v1/health | 헬스체크(DB `SELECT 1` 결과) |
| http://localhost:8000/docs | Swagger UI |
| http://localhost:8000/openapi.json | OpenAPI 문서(프런트 API 타입 생성용) |

- 로그는 콘솔이 아니라 `backend/logs/app.log`(`LOG_FILE`)에만 남습니다(기동 실패 원인도 여기서 확인). gunicorn 마스터의 기동·워커 관리 로그도 `backend/gunicorn.conf.py`(gunicorn이 실행 폴더에서 자동으로 읽음)가 같은 파일·형식으로 보냅니다. 각 줄에 KST 시각과 요청 추적 ID가 있고(요청 밖은 `-`), 이메일·휴대전화 번호·IP 주소(IPv4·IPv6)는 가립니다. 응답 헤더 `X-Trace-Id`로 해당 요청의 로그를 찾을 수 있습니다(CORS 사전 요청 포함).
- 주기 작업은 워커마다 뜨는 스케줄러가 MariaDB `GET_LOCK`을 잡은 워커 하나에서만 실행합니다. 잠금은 동시 실행만 막으므로, 한 워커가 먼저 끝낸 뒤 다른 워커가 같은 주기에 다시 실행할 수 있습니다. 그래서 등록하는 작업은 여러 번 실행해도 결과가 같게(멱등) 만듭니다.

### 테스트·린트

```bash
uv run pytest -q              # 커버리지: uv run pytest -q --cov
uv run ruff check .
uv run ruff format --check .
```

- 테스트는 `TEST_DATABASE_URL`만 씁니다. DB명이 `_test`로 끝나지 않으면 테스트 세션을 시작하지 않습니다(종료 코드 4).
- 세션 시작 시 테스트 스키마에 마이그레이션을 적용하고, 테스트마다 트랜잭션을 롤백해 데이터를 격리합니다. 테스트 중에는 스케줄러가 꺼지고 로그는 임시 폴더에 씁니다.
- 로컬·CI는 MariaDB 12.3(`innodb_snapshot_isolation` 기본 ON)입니다. 이 값이 꺼진 서버(예: MariaDB 11.4 기본값)에서는 스냅숏 충돌(1020)을 확인하는 테스트 1개(`test_write_concurrency.py`의 내 정보 수정 경합)를 이유와 함께 건너뜁니다(`pytest -rs`로 확인).

### CORS·쿠키 메모

- 허용 출처는 `CORS_ALLOW_ORIGINS`(기본 `http://localhost:5173`)뿐이며 `allow_credentials=True`입니다. 메서드(`GET, POST, PUT, PATCH, DELETE, OPTIONS`)와 헤더(`Accept, Accept-Language, Content-Language, Content-Type`)는 와일드카드 없이 명시합니다. 프런트가 읽을 수 있게 `X-Trace-Id`, `Content-Disposition`, `Retry-After`를 노출합니다.
- 프런트엔드는 쿠키를 보내는 API 요청에 `credentials: "include"`를 지정합니다.
- 인증 토큰은 HttpOnly·`SameSite=Lax` 쿠키에만 담고, 로컬 http이므로 `Secure`는 끕니다. 브라우저 주소와 API 주소는 모두 `localhost`로 맞춥니다(`127.0.0.1`과 섞으면 출처·쿠키가 달라집니다).
- CSRF 토큰은 쓰지 않습니다(A14). 대신 `POST`·`PUT`·`PATCH`·`DELETE` 요청에 `Origin` 헤더가 있고 허용 출처(`CORS_ALLOW_ORIGINS`)가 아니면 처리 전에 403 `ORIGIN_NOT_ALLOWED`로 거부합니다(`Origin`이 없는 curl 같은 비브라우저 요청은 통과). 상태를 바꾸는 API는 `GET`으로 만들지 않으므로 `GET`으로 부르면 405입니다.
- 브라우저는 같은 출처의 `POST`에도 `Origin`을 붙이므로, Swagger UI(`http://localhost:8000/docs`)에서 로그인 같은 `POST`를 시험하려면 `CORS_ALLOW_ORIGINS`에 `http://localhost:8000`을 더합니다(예: `http://localhost:5173,http://localhost:8000`).

### 인증(로그인·쿠키) 동작

| API | 설명 |
|---|---|
| `POST /api/v1/auth/signup` | 회원 가입. `USER` 역할·직접 가입·활성 상태로 만들고 **201(본문 없음, 토큰 쿠키 없음)** 을 줍니다. 아이디는 앞뒤 공백 제거·소문자화한 뒤 `^[a-z0-9_-]{4,20}$`(영문·숫자·`_`·`-` 4~20자, `.` 불가, 첫 글자 제한 없음)이어야 하고 소문자로 저장합니다(틀리면 400 `field: login_id`, "아이디는 영문·숫자·밑줄(_)·하이픈(-)으로 4~20자를 입력해 주세요."). 표시 이름 1~50자, 이메일 254자 이하, 휴대전화는 선택(공백·하이픈 제거 후 숫자 10~11자리), 비밀번호 12~128자(공백 유지, 조합 규칙 없음)와 확인값. 입력 오류는 400과 `field`, 아이디·이메일 중복(대소문자·앞뒤 공백 무시)은 409 `DUPLICATE_LOGIN_ID`·`DUPLICATE_EMAIL`과 `field`. |
| `POST /api/v1/auth/login` | 사용자(`USER`) 로그인. 본문 `{login_id, password}`, 성공 200 `AuthSession` |
| `POST /api/v1/admin/auth/login` | 관리자(최고관리자·중간관리자·일반 관리자) 로그인. 본문·응답은 사용자 로그인과 같음 |
| `POST /api/v1/auth/refresh` | 토큰 갱신(회전, 사용자·관리자 공통). 성공 200 `{"access_expires_at": "YYYY-MM-DD HH:mm:ss"}`(새 액세스 토큰 만료)와 새 두 쿠키 |
| `POST /api/v1/auth/logout` | 현재 로그인(토큰 묶음) 폐기와 두 쿠키 삭제(사용자·관리자 공통). 204(본문 없음). 액세스 토큰이 만료됐거나 쿠키가 없어도 204, 다른 기기의 로그인은 유지. 같은 쿠키로 동시에 여러 번 보내거나 갱신과 겹쳐도 모두 204이며, 겹친 갱신이 만든 새 토큰까지 그 묶음 전체가 폐기됩니다 |
| `GET /api/v1/auth/me` | 로그인 상태: 200 `AuthSession`. `access_expires_at`은 요청에 실린 액세스 토큰의 만료 시각 |
| `GET`·`PATCH /api/v1/me` | 내 정보 조회와 수정: 200 `MyProfile`. 수정 본문은 `{display_name, email, phone}`(보내지 않은 항목은 그대로, `phone`이 `null`·빈 값이면 삭제, 그 밖의 필드는 400, 다른 회원의 이메일은 409 `DUPLICATE_EMAIL`·`field: email`). 본인만 대상 |
| `PUT /api/v1/me/password` | 비밀번호 변경 `{current_password, new_password, new_password_confirm}` → 204. 현재 비밀번호가 틀리면 400 `CURRENT_PASSWORD_MISMATCH`·`field: current_password`, 길이·확인 오류는 400 `VALIDATION_ERROR`·`field: new_password`/`new_password_confirm`. 다른 기기의 로그인은 유지 |
| `PUT /api/v1/me/password/temporary` | 임시 비밀번호 변경 `{new_password, new_password_confirm}` → 204. 변경 필요 표시가 있는 회원만(아니면 403 `PASSWORD_CHANGE_NOT_REQUIRED`). 성공하면 표시를 지우고 현재 로그인을 끝내고 두 쿠키를 지우므로 다시 로그인합니다(이어서 로그아웃을 불러도 204). |

- 응답 형태(이름은 `openapi.json`의 스키마 이름과 같습니다. 토큰 값은 어떤 본문에도 없습니다):
  - `AuthSession`: `{"user": {"id", "login_id", "display_name", "role", "must_change_password"}, "access_expires_at"}`. `access_expires_at`은 액세스 토큰 JWT `exp`와 같은 초의 KST `YYYY-MM-DD HH:mm:ss`입니다.
  - `MyProfile`: `{"login_id", "display_name", "email", "phone", "role", "status", "created_at", "registered_via"}`. `phone`은 없으면 `null`, `status`는 `active`·`inactive`, `registered_via`는 `self`(직접 가입)·`admin`(관리자 등록), `created_at`은 KST 문자열입니다.
  - `role`은 소문자 `super_admin`·`mid_admin`·`admin`·`user`입니다(DB 역할 코드 `SUPER_ADMIN`·`MIDDLE_ADMIN`·`ADMIN`·`USER`에 차례로 대응).
- 로그인 영역 분리(양방향 차단): 관리자 3역할 계정이 사용자 로그인을, `USER` 계정이 관리자 로그인을 쓰면 비밀번호가 맞아도 일반 실패와 같은 401 `INVALID_CREDENTIALS`이고 토큰 쿠키를 주지 않으며 연속 실패 수에 넣지 않습니다. 로그인 이력에는 `PORTAL_MISMATCH` 결과로 남습니다.
- 쿠키: 로그인하면 `access_token`(JWT HS256, `HttpOnly; SameSite=Lax; Path=/api; Max-Age=28800`)과 `refresh_token`(무작위 값, `HttpOnly; SameSite=Lax; Path=/api/v1/auth; Max-Age=86400`)을 줍니다. 관리자 로그인도 같은 쿠키를 주므로 갱신·로그아웃은 두 영역 모두 `/api/v1/auth/refresh`·`/api/v1/auth/logout`을 씁니다. Domain은 생략하고 `Secure`는 끕니다. 토큰은 JSON 본문에 넣지 않습니다.
- 수명: 로그인 한 번이 토큰 묶음 하나이며 묶음은 로그인부터 24시간 뒤 만료됩니다(유휴 만료 없음). 액세스 토큰은 8시간(묶음 만료를 넘지 않음), 갱신 때 쿠키 Max-Age는 min(8시간, 묶음 남은 시간)입니다. 리프레시 토큰은 쓸 때마다 새 값으로 바뀌고(같은 묶음 만료를 이어받음), 이미 쓴 토큰이 다시 오면 탈취로 보고 그 묶음 전체를 폐기합니다. 갱신 실패(없음·만료·폐기·재사용)는 401과 쿠키 삭제입니다. 같은 리프레시 토큰으로 갱신을 동시에 여러 번 보내면 하나만 성공하고 나머지는 재사용으로 판정되어 그 묶음이 폐기되므로, 프런트엔드는 갱신 요청을 한 번에 하나만 보냅니다.
- 매 요청 검사: 보호 API는 액세스 토큰의 서명·만료를 보고, 매번 DB에서 회원(존재·미삭제·활성)과 토큰 묶음(미폐기·미만료)을 읽습니다(캐시 없음). 실패하면 401 `UNAUTHORIZED`. 임시 비밀번호 변경이 필요한 회원은 `GET /api/v1/auth/me`·`GET /api/v1/auth/permissions`(이때는 빈 메뉴 `{"menus": []}`)·`POST /api/v1/auth/refresh`·`POST /api/v1/auth/logout`·`PUT /api/v1/me/password/temporary` 외의 보호 API에서 403 `PASSWORD_CHANGE_REQUIRED`를 받습니다(허용 목록은 `backend/app/auth/constants.py`의 `PASSWORD_CHANGE_ALLOWED_APIS` 한곳에 있습니다).
- 로그인 실패: 없는 아이디·틀린 비밀번호·잠긴 계정·비활성·삭제 계정, 다른 로그인 영역의 계정 모두 같은 401 `{"code": "INVALID_CREDENTIALS", "message": "아이디 또는 비밀번호가 올바르지 않습니다."}`입니다. 같은 아이디로 5회 연속 실패하면 15분 잠기고(잠금 중에는 맞는 비밀번호도 401), 잠금이 풀리면 실패 수를 0부터 다시 셉니다. 로그인 아이디도 가입과 같은 규칙으로 정규화(앞뒤 공백 제거·소문자화)하므로 대소문자를 가리지 않습니다. 가입 규칙(영문·숫자·`_`·`-` 4~20자)에 맞지 않는 아이디는 DB 콜레이션이 같게 보는 값(악센트·전각 문자 등)이어도 없는 아이디로 처리합니다. 아이디·비밀번호를 확인한 모든 시도는 로그인 이력(입력 아이디·회원·시각·IP·결과)에 남습니다. 단, 요청 형식 오류(항목 누락·빈 값·아이디 100자 초과·비밀번호 128자 초과)로 400 `VALIDATION_ERROR`를 받은 요청은 계정을 확인하기 전에 거부되므로 로그인 시도로 보지 않아 이력과 실패 수에 넣지 않습니다(128자를 넘는 비밀번호는 가입 규칙상 맞을 수 없습니다). `Origin` 거부(403 `ORIGIN_NOT_ALLOWED`)도 같습니다.
- 개인정보: 비밀번호는 Argon2id 해시만, 이메일·휴대전화는 `PII_ENCRYPTION_KEY`(Fernet)로 암호화해 저장하고, 이메일 중복은 소문자로 정규화한 이메일의 HMAC-SHA256(`EMAIL_HMAC_KEY`) 고유 제약으로 막습니다. 응답·로그에는 비밀번호·해시·토큰을 넣지 않습니다.
- 주기 작업 `token_cleanup`(1시간마다): 만료되거나 폐기된 지 7일이 지난 리프레시 토큰·묶음을 지웁니다.

### 권한·메뉴

메뉴는 상위·하위 2단계이고(K8), 권한은 역할 단위로만 줍니다(K1). 메뉴 키·구조(경로·상위·영역·사용 가능한 기능·고정 여부)는 코드(`backend/app/permissions/catalog.py`)가 정하고, 관리자는 이름·순서·활성 여부만 바꿉니다(메뉴 추가·삭제 없음, K9). 기능(실행권)은 소문자 7개 `read` 조회, `create` 등록, `update` 수정, `delete` 삭제, `download` 다운로드, `apply` 파일 반영, `status` 상태 변경입니다.

**메뉴 시드**(`uv run python -m app.cli seed`, 사용 가능한 기능은 괄호. 고정 메뉴 = 해당 영역 역할이 늘 접근, 권한 변경·비활성화 불가 400 `MENU_FIXED`)

| 영역 | 상위 메뉴(키) | 하위 메뉴(키) · 경로 · 사용 가능한 기능 |
|---|---|---|
| 사용자 | 분석 `user_analysis` | 대시보드 `dashboard` · `/dashboard` · (read) / 수거함 `bins` · `/bins` · (read, create: 점검 요청 등록) |
| 사용자 | 내 계정 `user_account`(고정) | 내 정보 `my_profile` · `/me` / 비밀번호 변경 `my_password` · `/me/password` (둘 다 고정) |
| 관리자 | 분석 `admin_analysis` | 대시보드 `admin_dashboard` · `/admin/dashboard` · (read) / 수거함 `admin_bins` · `/admin/bins` · (read) |
| 관리자 | 운영 `admin_operations` | 조치 요청 관리 `admin_requests` · `/admin/requests` · (read, status) / 전처리 결과 관리 `admin_results` · `/admin/results` · (read, apply, download) / 별도 데이터 관리 `admin_raw_data` · `/admin/raw-data` · (read) |
| 관리자 | 시스템 `admin_system` | 회원 관리 `admin_members` · `/admin/members` · (read, create, update, delete, status) / 권한·메뉴 관리 `admin_permissions` · `/admin/permissions` · (read, update) |
| 관리자 | 내 계정 `admin_account`(고정) | 내 정보 `admin_my_profile` · `/admin/me` / 비밀번호 변경 `admin_my_password` · `/admin/me/password` (둘 다 고정) |

**기본 권한표**(시드, 메뉴 접근권과 기능 실행권. 관리자 3역할은 관리자 영역 메뉴 전체에 접근)

| 메뉴 | 최고관리자 `super_admin` | 중간관리자 `mid_admin` | 일반 관리자 `admin` | 사용자 `user` |
|---|---|---|---|---|
| 대시보드 `admin_dashboard` | read | read | read | - |
| 수거함 `admin_bins` | read | read | read | - |
| 조치 요청 관리 `admin_requests` | read, status | read, status | read, status | - |
| 전처리 결과 관리 `admin_results` | read, apply, download | read, apply, download | read, download | - |
| 별도 데이터 관리 `admin_raw_data` | read | read | read | - |
| 회원 관리 `admin_members` | read, create, update, delete, status | read, create, update, status | read, create, update, status | - |
| 권한·메뉴 관리 `admin_permissions` | read, update | read, update | read, update | - |
| 대시보드 `dashboard` | - | - | - | read |
| 수거함 `bins` | - | - | - | read, create |
| 내 계정(고정) | 접근 | 접근 | 접근 | 접근 |

**기본 위임**(역할 단위, 유효 여부만 켜고 끔, K2·K3): 최고관리자 -> 중간관리자에게 (대상 일반 관리자: 관리자 메뉴 7개 접근과 위 표의 중간관리자 기능, 대상 사용자: 사용자 메뉴 2개 접근과 모든 사용 가능 기능), 최고관리자 -> 일반 관리자에게 (대상 사용자: 사용자 메뉴 2개 접근과 모든 사용 가능 기능). 모두 31개입니다.

- 시드는 여러 번 실행해도 같습니다. 메뉴·권한·위임은 없는 행만 넣으므로 관리자가 바꾼 메뉴 이름·순서·활성 여부, 회수한 권한, 끈 위임을 덮어쓰지 않습니다(메뉴 구조 값만 코드에 맞춥니다). 권한을 회수하면 행을 지우지 않고 `granted`를 끕니다.
- 권한 검사: 보호 API는 `Depends(require_permission(<메뉴 키>, <기능>))`(`backend/app/permissions/dependencies.py`)로 매 요청 DB에서 확인합니다(캐시 없음, K10). 메뉴와 그 상위 메뉴가 모두 활성이고, 역할에 메뉴 접근권과 그 기능 실행권이 있어야 통과하며, 아니면 403 `FORBIDDEN`입니다. 메뉴 접근을 회수하면 실행권이 남아 있어도 막힙니다. 권한·활성 여부를 바꾸면 다시 로그인하지 않아도 다음 요청부터 적용됩니다. `/api/v1/me` 계열은 로그인만 확인합니다.
- `/api/v1/admin/*` 아래 API는 관리자 3역할만 쓸 수 있고 `USER`는 403입니다(관리자 로그인 `POST /api/v1/admin/auth/login`은 예외, G4).

| API | 설명 |
|---|---|
| `GET /api/v1/auth/permissions` | 내 메뉴: 200 `{"menus": MenuNode[]}`, `MenuNode = {key, name, path, children, actions}`. 역할이 접근할 수 있는 활성 메뉴만 정렬 순서대로(상위가 비활성이면 하위 전체 제외, 볼 하위가 없는 상위도 제외). 상위 메뉴는 `path` null·`actions` 빈 배열, `actions`는 그 역할이 가진 실행권 |
| `GET /api/v1/admin/permissions/roles` | 역할 4개와 요청자가 관리할 수 있는지(`manageable`). `admin_permissions` read |
| `GET /api/v1/admin/permissions/roles/{role}` | 대상 역할 영역의 메뉴 트리별 접근권·실행권과 칸마다 바꿀 수 있는지(`editable`). read. 없는 역할 404 |
| `PUT /api/v1/admin/permissions/roles/{role}/menus/{menu_key}/access` | 메뉴 접근권 부여·회수 `{granted}` -> 200 `{role, menu_key, scope, granted, changed}`. `admin_permissions` update |
| `PUT /api/v1/admin/permissions/roles/{role}/menus/{menu_key}/actions/{action}` | 기능 실행권 부여·회수 `{granted}`. update |
| `POST /api/v1/admin/permissions/delegations/search` | 위임 검색 `{grantee_role?, target_role?, menu_key?, is_active?, page, size}` -> `{items, total, page, size}`. read |
| `POST /api/v1/admin/permissions/delegations` | 위임 생성 `{grantee_role, target_role, menu_key, scope}`(`scope`는 `access` 또는 기능) -> 201. update |
| `PATCH /api/v1/admin/permissions/delegations/{id}` | 위임 유효 여부 `{is_active}`. 끄면 그 역할은 다음 요청부터 해당 변경을 못 하지만 이미 바꾼 권한은 그대로(K4). update |
| `POST /api/v1/admin/permissions/history/search` | 권한 이력 `{role?, menu_key?, kind?, changed_from?, changed_to?, page, size}`(`kind`: `permission`·`menu`·`delegation`, 기간은 `changed_from <= 시각 < changed_to`) -> 최신순 `{items, total, page, size}`. read |
| `GET /api/v1/admin/menus` | 메뉴 전체 트리(키·이름·경로·영역·순서·활성·고정·사용 가능한 기능). 최고관리자만 |
| `PATCH /api/v1/admin/menus/{menu_key}` | 메뉴 `{name?, sort_order?, is_active?}` 변경(이름 앞뒤 공백 제거 후 1~50자, 순서 0 이상). 최고관리자만. 메뉴 권한이 아니라 역할로만 막으므로 권한·메뉴 관리 메뉴를 꺼도 다시 켤 수 있습니다 |

- 권한 변경 규칙: 대상 역할은 요청자보다 낮아야 합니다(동급·상위·최고관리자 대상은 403). 최고관리자는 하위 세 역할을, 중간관리자·일반 관리자는 자기 역할의 유효한 위임 범위(같은 대상 역할·메뉴·범위) 안만 바꿉니다(밖은 403). 관리자 영역 메뉴는 관리자 역할에만, 사용자 영역 메뉴는 `user`에만 줄 수 있고(400 `MENU_AREA_MISMATCH`), 메뉴에 없는 기능은 400 `ACTION_NOT_AVAILABLE`, 상위 메뉴는 400 `PARENT_MENU_NOT_ASSIGNABLE`, 고정 메뉴는 400 `MENU_FIXED`, 없는 역할·메뉴는 404입니다. 같은 값으로 보내면 변경·이력 없이 200(`changed: false`)이고, 거부되면 아무것도 저장하지 않습니다.
- 위임 규칙: 위임받는 역할은 요청자보다 낮고 `user`가 아니며 대상 역할은 위임받는 역할보다 낮아야 합니다(400 `INVALID_DELEGATION`, 요청자보다 높거나 같은 역할에 위임은 403). 최고관리자는 그 안에서 자유롭게, 중간관리자는 자기 위임 범위 안에서만 일반 관리자에게 위임합니다. 일반 관리자는 위임을 만들거나 바꿀 수 없습니다(403). 같은 위임은 하나만(409 `DUPLICATE_DELEGATION`).
- 이력: 권한 부여·회수, 메뉴 설정 변경, 위임 생성·변경마다 1건(변경자·시각·대상 역할·메뉴·범위·부여 여부·변경 전후 값)을 남깁니다.

### 관리자 회원 관리

회원 관리 메뉴(`admin_members`) API입니다. 관리자 3역할만 쓰고(`user`는 403), 각 API는 아래 기능 실행권을 매 요청 확인합니다(없으면 403 `FORBIDDEN`, 미인증 401). 기본 시드에서 삭제(`delete`)는 최고관리자만 가집니다.

| API | 기능 | 설명 |
|---|---|---|
| `POST /api/v1/admin/members/search` | read | 검색 `{keyword?, role?, status?, page, size}` -> `{items, total, page, size}`. `keyword`는 앞뒤 공백을 지운 뒤 아이디·표시 이름 부분 일치(대소문자 무시, `%`·`_`는 글자 그대로), `role`은 `super_admin`·`mid_admin`·`admin`·`user`, `status`는 `active`·`inactive`, 조건은 함께 적용(AND). 삭제된 회원은 빠지고 가입일 최신순. 항목 `{id, login_id, display_name, email, phone, role, status, registered_via, created_at, manageable}`의 이메일·휴대전화는 **가린 값**입니다(O2): 이메일은 로컬부 앞 2글자(로컬부가 2자 이하면 1글자) + `***` + 도메인(`al***@example.com`, `a***@x.io`), 휴대전화는 앞 3자리·뒤 4자리만(`010****5678`), 없으면 `null` |
| `GET /api/v1/admin/members/{member_id}` | read | 상세 `{id, login_id, display_name, email, phone, role, status, registered_via, created_at, updated_at, must_change_password, locked, manageable}`(이메일·휴대전화 전체 값, `locked`는 지금 로그인 잠금 중인지). 없거나 삭제된 회원 404 `NOT_FOUND`, 형식이 틀린 ID 400(`field: member_id`) |
| `POST /api/v1/admin/members` | create | 신규 등록 `{login_id, display_name, email, phone, password, password_confirm}` -> 201 상세. 가입과 같은 정규화·검증(400·`field`)과 중복 409(`DUPLICATE_LOGIN_ID`·`DUPLICATE_EMAIL`). 역할 `user`·등록 경로 `admin`·활성으로 만들고, 등록된 회원은 사용자 로그인을 씁니다 |
| `PATCH /api/v1/admin/members/{member_id}` | update | 정보 수정 `{display_name?, email?, phone?}`(보낸 항목만, `phone`이 `null`·빈 값이면 삭제) -> 200 상세. 내 정보 수정과 같은 검증, 다른 회원의 이메일 409 `DUPLICATE_EMAIL`, 그 밖의 필드 400 |
| `PUT /api/v1/admin/members/{member_id}/status` | status | `{status: active\|inactive}` -> 200 상세. 비활성화하면 그 회원의 모든 로그인(토큰 묶음)을 폐기해 남은 액세스·리프레시 토큰이 다음 요청부터 401이고 로그인도 401 `INVALID_CREDENTIALS`입니다. 다시 활성화하면 로그인할 수 있습니다. 같은 상태면 변경·이력 없이 200 |
| `PUT /api/v1/admin/members/{member_id}/role` | update | `{role}` -> 200 상세. 현재 역할과 새 역할이 모두 요청자보다 낮아야 하고(아니면 403), `super_admin`은 누구에게도 줄 수 없습니다(400 `ROLE_NOT_ASSIGNABLE`, K7). 계정당 역할 하나(G9)이고, 로그인은 유지된 채 다음 요청부터 새 역할의 메뉴·권한이 적용됩니다(A13). 같은 역할이면 변경·이력 없이 200. 사용자를 관리자 역할로 바꾸면 남은 담당 구역을 모두 해제하고 `assign_zones` 이력도 남깁니다 |
| `DELETE /api/v1/admin/members/{member_id}` | delete | 소프트 삭제(`deleted_at`만 표시, E2·K5) -> 204. 모든 로그인을 폐기하고, 이후 상세·변경은 404, 검색에서 빠지며 로그인은 401 `INVALID_CREDENTIALS`입니다. 다시 삭제하면 404 |
| `POST /api/v1/admin/members/{member_id}/temporary-password` | update | 임시 비밀번호 발급(A15) -> 200 `{temporary_password}`(16자, 헷갈리는 `0`·`O`·`o`·`1`·`l`·`I` 없음, `Cache-Control: no-store`). **한 번만** 보여 주며 DB에는 Argon2id 해시만 저장하고 이력·로그에도 남기지 않습니다. 변경 필요 표시를 켜고 로그인 잠금(실패 수·잠금 시각)을 풀어 줍니다. 그 회원은 임시 비밀번호로 로그인한 뒤 `PUT /api/v1/me/password/temporary`로 바꿔야 다른 API를 씁니다(기존 로그인도 다음 요청부터 같은 제한) |
| `POST /api/v1/admin/members/{member_id}/history` | read | 회원 이력 `{page, size}` -> 최신순 `{items, total, page, size}`. 항목 `{id, action, changed_fields, previous_role, new_role, changed_by_login_id, changed_by_display_name, changed_at, added_zone_ids, removed_zone_ids}`(`added_zone_ids`·`removed_zone_ids`는 담당 구역 배정 이력에만 값이 있음). 삭제된 회원의 이력도 조회합니다(없는 ID는 404) |

- **관리 가능 대상**(위임 범위, 명세 5절 역할표): 바꾸는 API(정보 수정·상태 변경·역할 변경·삭제·임시 비밀번호 발급)는 대상 회원의 역할이 요청자 역할보다 낮을 때만 됩니다.

  | 요청자 | 바꿀 수 있는 회원 |
  |---|---|
  | 최고관리자 | 중간관리자·일반 관리자·사용자 |
  | 중간관리자 | 일반 관리자·사용자 |
  | 일반 관리자 | 사용자 |

  동급·상위 회원과 본인은 403이며 아무것도 저장하지 않습니다(본인 정보는 `/api/v1/me`에서 바꿉니다). 조회(검색·상세·이력)는 read 권한만 있으면 모든 회원을 보고, 항목의 `manageable`이 요청자가 그 회원을 바꿀 수 있는지 알려 줍니다.
- **마지막 활성 최고관리자**(명세 7.1 '최초 최고관리자', K7): 대상이 마지막 활성(삭제되지 않은) 최고관리자이면 비활성화·삭제·역할 변경은 요청자와 무관하게 409 `LAST_SUPER_ADMIN`입니다(관리 가능 대상 검사보다 먼저). 이 세 변경은 같은 트랜잭션에서 최고관리자 역할 행을 잠그고(SELECT … FOR UPDATE) 활성 인원을 센 뒤 바꾸므로, 동시에 와도 활성 최고관리자가 0명이 되지 않습니다.
- 검사 순서: 없거나 삭제된 회원 404 -> 마지막 활성 최고관리자 409 -> 관리 가능 대상 403 -> 같은 값이면 변경 없이 200.
- **삭제한 회원의 아이디·이메일은 다시 쓸 수 없습니다.** 소프트 삭제라 행이 남고, 아이디·이메일(HMAC) 고유 제약이 그대로 걸리므로 같은 아이디·이메일로 가입·등록하면 409입니다.
- 이력(E4): 등록(`admin_create`), 정보 수정(`admin_update_profile`), 활성화·비활성화(`activate`·`deactivate`), 역할 변경(`change_role`), 삭제(`delete`), 임시 비밀번호 발급(`issue_temporary_password`), 담당 구역 배정(`assign_zones`)마다 대상·작업자·작업 종류·바뀐 항목 이름·시각을 1건 남깁니다. 이메일·휴대전화·비밀번호 값은 남기지 않고, 역할 변경만 이전·새 역할(DB에는 `role:USER->ADMIN`)을 남깁니다. 본인 작업(`signup`·`update_profile`·`change_password`·`change_temporary_password`)과 콘솔 시드(`create_super_admin`, 작업자 없음)도 같은 이력에 보입니다.

### 별도 데이터 관리·구역·담당 구역

원본 CSV는 콘솔 명령으로 적재하고([샘플 CSV 적재](#샘플-csv-적재)), 웹에서는 파일별로 **조회만** 합니다(원본의 화면 등록·수정·삭제 없음). 별도 데이터 관리 API는 관리자 3역할만 쓰고(`user`는 403) 메뉴 `admin_raw_data`의 read 실행권을 매 요청 확인합니다(회수하면 403).

| API | 권한 | 설명 |
|---|---|---|
| `GET /api/v1/admin/raw-data/files` | admin_raw_data read | `{files: [{kind, table, headers, row_count, last_loaded_at, loads}]}`. `kind`는 `master`·`measurements`·`collections` 순, `table`은 `raw_bins`·`raw_bin_measurements`·`raw_bin_collections`, `headers`는 CSV 헤더 순서, `loads`는 적재 기록(최신순) `{id, file_name, loaded_at, total_rows, inserted, duplicates, conflicts, errors}` |
| `POST /api/v1/admin/raw-data/bins/search` | admin_raw_data read | master 검색 `{loaded_from?, loaded_to?, bin_id?, bin_name?, zone_id?, zone_name?, bin_type?, threshold_min?, threshold_max?, page, size}` -> `{items, total, page, size}`, bin_id 오름차순. master는 업무 날짜가 없어 **적재 시각**으로 기간을 거릅니다 |
| `POST /api/v1/admin/raw-data/measurements/search` | admin_raw_data read | 측정 검색 `{measured_from?, measured_to?, measurement_id?, bin_id?, fill_min?, fill_max?, page, size}`, 측정 시각 내림차순(같으면 measurement_id 오름차순) |
| `POST /api/v1/admin/raw-data/collections/search` | admin_raw_data read | 수거 검색 `{collected_from?, collected_to?, collection_id?, bin_id?, page, size}`, 수거 시각 내림차순(같으면 collection_id 오름차순) |
| `GET /api/v1/admin/zones` | 관리자 3역할(메뉴 권한 불필요) | 구역 목록 `{zones: [{zone_id, zone_name, bin_count}]}`(raw_bins 기준, zone_id 순). 이름이 같은 구역(운정1동 행정복지센터 PZ002·PZ005, 월롱면 행정복지센터 PZ004·PZ015)도 zone_id로 나눠 그대로 줍니다(이름 뒤 ID 붙이기는 화면, S4) |
| `GET /api/v1/admin/members/{member_id}/zones` | admin_members read | 회원 담당 구역 `{zones: [{zone_id, zone_name}]}`(zone_id 순). 없거나 삭제된 회원 404 |
| `PUT /api/v1/admin/members/{member_id}/zones` | admin_members update | 담당 구역 **전체 교체** `{zone_ids: string[]}` -> 200 같은 형태. 빈 배열이면 모두 해제 |

- 검색 항목은 CSV 헤더 열과 출처 `file_name`(입력 파일명)·`source_row`(헤더를 1행으로 센 CSV 줄 번호)·`loaded_at`(적재 시각)입니다. 수치는 JSON 숫자입니다.
- 필터(명세 7.3절): ID·코드·분류(`bin_id`·`zone_id`·`bin_type`·`measurement_id`·`collection_id`)는 **정확히 일치**(대소문자 구분), 이름(`bin_name`·`zone_name`)은 **부분 일치**(대소문자 무시, `%`·`_`는 글자 그대로), 수치는 최소·최대를 **포함**하는 범위, 시각은 KST `시작 <= 값 < 종료`(한쪽만 주면 그쪽만)이고 모든 조건은 함께(AND) 적용합니다. 문자열 조건은 앞뒤 공백을 지우고 빈 값은 조건 없음입니다.
- 오류: 시각 형식 위반 400 `INVALID_DATETIME`(예: `measured_from: "2026-11-28"`), 시작 >= 종료 400 `INVALID_RANGE`(`field`: 종료 쪽), 최소 > 최대 400 `INVALID_NUMBER_RANGE`(`field`: 최대 쪽), 알 수 없는 필드 400.
- 담당 구역(K6): 대상은 `user` 역할 회원만입니다(관리자 역할 대상은 400 `ZONE_ASSIGNMENT_NOT_ALLOWED`, 관리자는 늘 전체 구역). [관리 가능 대상](#관리자-회원-관리) 규칙(요청자보다 낮은 역할만, 아니면 403)과 없는·삭제된 회원 404를 따르고, raw_bins에 없는 zone_id나 중복 값은 400(`field: zone_ids`)입니다. 검사 순서는 404 -> 403 -> `ZONE_ASSIGNMENT_NOT_ALLOWED` -> 없는 zone_id입니다. 바뀌면 회원 이력에 `assign_zones`(바뀐 항목 `zones`, `added_zone_ids`·`removed_zone_ids`) 1건을 남기고, 같은 구성이면 변경·이력 없이 200입니다. 해제는 소프트 삭제(`member_zone.deleted_at`)이고 다시 배정하면 같은 행을 되살립니다. 사용자를 관리자 역할로 바꾸면 같은 트랜잭션에서 배정을 모두 해제하고 `assign_zones` 이력(`removed_zone_ids`)을 남기므로, 관리자 역할 회원에게는 배정이 남지 않고 다시 사용자로 바꿔도 예전 배정이 되살아나지 않습니다.
- 이후 사용자 조회 API는 `app.zones.service.get_zone_scope(db, member)`로 담당 구역 조건을 붙입니다. 관리자 3역할은 `all_zones=True`(전체), 사용자는 배정된 `zone_ids` 집합(비어 있으면 '담당 구역이 없습니다')입니다.

### 전처리 결과 업로드(검사·미리보기·대기 묶음)

관리자가 SYNCBOX 결과 파일(`bin_latest`·`bin_hourly`)을 올리면 서버가 기준 기간을 파일에서 읽고 모든 행을 검사한 뒤, 요청자 본인의 **대기 묶음**(결과 종류마다 칸 하나)에 임시 저장합니다. 두 칸이 모두 유효하면 `ready: true`이고, 반영(현재 결과 전환)과 반영된 결과 조회는 [전처리 결과 반영·현재 결과](#전처리-결과-반영현재-결과)를 봅니다. API는 관리자 3역할만 쓰고(`user`는 403) 메뉴 `admin_results`의 기능 실행권을 매 요청 확인합니다. 기본 권한은 최고관리자·중간관리자가 read·apply·download, 관리자가 read·download입니다.

| API | 권한 | 설명 |
|---|---|---|
| `POST /api/v1/admin/results/uploads` | admin_results apply | `multipart/form-data`: `file`(.xlsx 또는 .csv), `result_type`(`bin_latest`·`bin_hourly`), `pin_name`(앞뒤 공백 제거 후 1~100자), `batch_id`(선택). 201과 묶음 보기. `batch_id`가 없으면 파일의 기간으로 새 묶음을 만들고, 있으면 그 묶음의 같은 종류 칸에 넣습니다(이미 있으면 **교체**: 이전 업로드는 `REPLACED`, 파일 내용 삭제) |
| `GET /api/v1/admin/results/batches` | admin_results read | `{batches: [묶음 보기]}`: 본인의 만료 전 대기 묶음, 생성 최신순 |
| `GET /api/v1/admin/results/batches/{batch_id}` | admin_results read | 묶음 보기. 본인의 대기·취소·반영·superseded 묶음을 **만료 시각(생성 + 24시간) 전까지**(만료 시각이 지났거나 다른 관리자의 묶음은 상태와 관계없이 404 `BATCH_NOT_FOUND`) |
| `POST /api/v1/admin/results/batches/{batch_id}/cancel` | admin_results apply | 묶음 취소: 칸의 파일 내용을 지우고 `cancelled`. 이후 그 묶음으로 업로드·취소는 404 |
| `GET /api/v1/admin/results/uploads/{upload_id}/errors.csv` | admin_results download | 오류 행 CSV(아래). 본인 묶음의 업로드가 아니면 404 |

- 묶음 보기: `{batch_id, status(pending·cancelled·expired·applied·superseded), period_start, period_end, created_at, expires_at, ready, missing(빈 칸의 결과 종류), files: {bin_latest, bin_hourly}}`. 칸마다 `{upload_id(UUID v7), result_type, pin_name, file_name, file_format, uploaded_at, exported_at, row_count, valid, error_count, errors(처음 100건 {row, field, reason}), preview_rows(앞 10행), same_as_active}`이고 빈 칸은 null입니다. `same_as_active`는 유효한 업로드이고 그 기간·종류의 현재 업로드가 있으면 정규화 내용 지문이 같은지(true면 반영할 때 집계 행을 재사용), 아니면 null입니다. `exported_at`은 XLSX 문서 속성(`docProps/core.xml`의 수정 시각, 없으면 생성 시각)을 KST로 바꾼 값이며 CSV이거나 속성이 없으면 null입니다. 미리보기 값은 정규화한 문자열(시각 KST, 수치 십진 표기 `80.0` -> `80`)이고 빈값은 null입니다(미확인 수거함의 `fill_pct`·`is_over_threshold`·`measured_at`은 null 그대로).
- 묶음은 생성 후 **24시간**이 지나면 만료입니다. 만료 시각이 지나면 주기 작업 전이라도 조회·업로드·취소가 404이고, 주기 작업 `result_batch_expiry`(10분마다, 여러 번 실행해도 결과가 같음)가 상태를 `EXPIRED`로 바꾸고 파일 내용을 지웁니다. 업로드 기록(파일명·SHA-256·행 수·오류)은 남습니다.
- 저장 내용: `result_batches`(소유 관리자·기간·상태·만료 시각·생성 IP의 HMAC), `result_uploads`(원래 파일명·형식·**파일 내용 LONGBLOB**(교체·취소·만료·밀려남 시 NULL)·내용 SHA-256·정규화 내용 지문·내보내기 시각·행 수·오류 수·유효 여부·상태·미리보기), `result_upload_errors`(행 번호·열·사유·원래 값, 2,000자 넘으면 앞부분 + `…(잘림)`), `result_batch_history`(`CREATE`·`ADD_FILE`·`REPLACE_FILE`·`CANCEL`·`EXPIRE`·`APPLY`·`REUSE`·`SUPERSEDE`·`DELETE_CONTENT`, 작업자·시각).
- 정규화 내용 지문(SHA-256): 유효한 업로드에만 계산합니다. 행을 결과 키로 정렬하고 시각은 KST 문자열, 수치는 같은 값이면 같은 표기, 빈값은 null로 직렬화하므로 **같은 내용의 XLSX와 CSV, 행 순서만 다른 파일은 지문이 같습니다**(파일명·형식은 넣지 않음).

**검사 규칙**(명세 2절·3절·7.3절·8절)

1. 파일 수준(400, `field: file`, 아무것도 저장하지 않음): 확장자가 `.xlsx`·`.csv`가 아님(대소문자 무시) `UNSUPPORTED_FILE_TYPE`, 열 수 없는 XLSX·UTF-8이 아닌 CSV(BOM 허용, CP949 거부) `FILE_READ_ERROR`, XLSX에 `result` 시트 없음 `RESULT_SHEET_MISSING`, 첫 행 헤더가 결과 종류의 헤더와 순서까지 같지 않음 `INVALID_HEADER`(메시지에 필요한 헤더를 보여 줌), 헤더 아래 데이터 행 없음 `EMPTY_FILE`, 파일이 DB `max_allowed_packet`을 넘어 저장할 수 없음 `FILE_TOO_LARGE`([아래](#max_allowed_packet-늘리기) 참고). 빈 행과 XLSX 오른쪽 끝의 빈 열은 무시합니다.
   - `bin_latest`: `period_start,period_end,zone_id,zone_name,bin_id,bin_name,bin_type,measured_at,last_collected_at,fill_pct,threshold_pct,is_over_threshold`
   - `bin_hourly`: `period_start,period_end,zone_id,zone_name,bin_id,bin_name,hour_start,measurement_count,over_count,avg_fill_pct`
2. 기준 기간(400 `INVALID_PERIOD`, 처음 문제 행의 `row`·`field`, 아무것도 저장하지 않음): 모든 행의 `period_start`·`period_end`가 `YYYY-MM-DD HH:mm:ss`(또는 XLSX 날짜·시간 셀)로 비어 있지 않고 모두 같은 한 쌍이어야 합니다. 시작은 **정시**(아니면 `field: period_start`), 길이는 정확히 **12시간**(아니면 `field: period_end`)입니다. 첫 데이터 행의 기간 자체(정시·12시간)를 다른 행과 비교하기 전에 검사하므로, 첫 행만 `00:30:00~12:30:00`이면 `row: 2`입니다. 파일명·업로드 시각으로 기간을 추정하지 않습니다. `batch_id`의 묶음과 기간이 다르면 400 `PERIOD_MISMATCH`(`row: 2`, `field: period_start`, 시작이 같으면 `period_end`)이고 묶음은 바뀌지 않습니다.
3. 행 검사(모든 행, 오류가 있어도 업로드는 저장하고 `valid: false`, 한 행의 여러 열 오류는 각각 셉니다):
   - 공통: 값은 앞뒤 공백을 지우고 빈 셀·빈 문자열은 빈값입니다. `zone_id`·`zone_name`·`bin_id`·`bin_name`(`bin_latest`는 `bin_type`도)은 필수이고 문자열 셀만 받습니다. XLSX에서 ID가 숫자 셀이면 앞자리 0이 사라질 수 있으므로 "CSV를 텍스트로 다시 가져오세요"를 안내합니다. 길이는 ID·분류 50자, 이름 100자입니다. `bin_id`는 적재한 master(`raw_bins`)에 있어야 하고(대소문자 구분), `zone_id`는 그 수거함의 구역과 같아야 합니다.
   - 시각은 `YYYY-MM-DD HH:mm:ss` 문자열(실제 날짜, `T`·날짜만·소수 초 거부) 또는 XLSX 날짜·시간 셀(가장 가까운 초로 반올림)만 받습니다. 수치는 십진수 문자열 또는 XLSX 숫자 셀만 받고 천 단위 쉼표·단위 기호(`%`)·지수 표기·불리언 셀은 거부하며 소수 넷째 자리까지 허용합니다.
   - `bin_latest`: `threshold_pct` 필수 0~100, `fill_pct` 빈값 또는 0~100, `is_over_threshold` 빈값 또는 0·1, `measured_at`·`last_collected_at` 빈값 또는 `period_end`보다 앞선 시각. `fill_pct`·`is_over_threshold`·`measured_at`은 셋 다 비우거나(미확인) 셋 다 채워야 하고, 채웠으면 `is_over_threshold`는 `fill_pct > threshold_pct`일 때만 1입니다. 두 시각이 모두 있으면 `measured_at`이 `last_collected_at`보다 늦어야 합니다. 같은 `bin_id`가 다시 나오면 뒤 행의 `bin_id` 오류입니다.
   - `bin_hourly`: `hour_start` 필수·정시·`period_start <= hour_start < period_end`, `measurement_count`·`over_count`는 0 이상 정수(값으로 판단: XLSX `3.0` 허용, `3.5` 거부), `over_count <= measurement_count`, `avg_fill_pct` 필수 0~100. 같은 `bin_id`·`hour_start`가 다시 나오면 뒤 행의 `hour_start` 오류입니다.
   - CSV 행의 열 개수가 헤더와 다르면 그 행은 `field: null` 오류 1건입니다.
4. 입력값 오류는 400 `VALIDATION_ERROR`와 `field`(`file`·`result_type`·`pin_name`·`batch_id`)이고, 없거나 다른 관리자의 `batch_id`는 404 `BATCH_NOT_FOUND`입니다. 파일 크기·행 수 상한은 없습니다(L1). 다만 파일 내용을 DB에 저장하므로 MariaDB가 받는 문장 크기(`max_allowed_packet`)는 넘을 수 없습니다.

#### max_allowed_packet 늘리기

업로드 저장 문장의 크기가 MariaDB `@@max_allowed_packet`(MariaDB 기본 16MiB)을 넘으면 500이 아니라 400 `FILE_TOO_LARGE`(`field: file`)로 안내하고 아무것도 저장하지 않습니다. DB 드라이버(PyMySQL)가 파일 내용을 16진 문자열로 보내므로 **필요한 크기는 파일 크기의 약 2배 + 미리보기 JSON의 2배 + 여유분 16KiB**입니다(예: 16MiB 설정이면 약 8MiB 파일까지). 더 큰 파일을 올리려면 값을 늘립니다.

```bash
# 현재 값 확인(바이트)
/opt/homebrew/opt/mariadb@12.3/bin/mariadb -e "SELECT @@GLOBAL.max_allowed_packet;"   # Homebrew mariadb@12.3

# 서버를 다시 시작할 때까지만(관리자 계정, 새 연결부터 적용): 예) 256MiB
/opt/homebrew/opt/mariadb@12.3/bin/mariadb -e "SET GLOBAL max_allowed_packet = 268435456;"
```

계속 쓰려면 MariaDB 설정 파일의 `[mysqld]` 절에 `max_allowed_packet=256M`을 넣고 서버를 다시 시작합니다(macOS Homebrew: `/opt/homebrew/etc/my.cnf` 또는 `/opt/homebrew/etc/my.cnf.d/*.cnf`, 다시 시작은 `brew services restart mariadb@12.3`, Windows: MariaDB 설치 폴더의 `data\my.ini`, 다시 시작은 서비스 관리자에서 MariaDB). 앱 서버도 다시 시작해 새 연결을 쓰게 합니다.

**오류 행 CSV**: `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="<result_type>_errors_<upload_id>.csv"`, UTF-8 BOM으로 시작하고(Excel에서 한글이 깨지지 않음) 줄 끝은 CRLF입니다. 헤더 `row,field,reason,value` 아래에 **모든** 오류(100건 제한 없음)를 파일 행 순서로 씁니다. `row`는 헤더를 1행으로 센 행 번호, `field`는 열 이름(열 개수 오류는 빈칸), `value`는 원래 값(2,000자 넘으면 잘림)입니다. Excel 수식 주입을 막으려고 `=`·`+`·`-`·`@`·탭·CR로 시작하는 값 앞에 `'`를 붙입니다(`=1+1` -> `'=1+1`). 오류가 없으면 헤더 한 줄만 있습니다.

**요청 횟수 제한**: `UPLOAD_RATE_LIMIT_ENABLED=true`(기본)이면 **새 묶음을 만드는 업로드**(`batch_id` 없음)는 같은 IP에서 60초에 1번입니다. 넘으면 429 `RATE_LIMITED`와 `Retry-After`(남은 초) 헤더를 줍니다. 같은 묶음에 두 번째 파일을 넣거나 교체하는 업로드(`batch_id` 있음)와 400으로 거부된 업로드는 세지 않습니다. IP는 평문으로 저장하지 않고 HMAC(`EMAIL_HMAC_KEY`로 만든 SHA-256)만 묶음에 남겨 DB에서 셉니다(워커가 여러 개여도 같음). 시연·테스트 중에는 `backend/.env`에 `UPLOAD_RATE_LIMIT_ENABLED=false`를 넣고 서버를 다시 시작하면 제한이 꺼집니다.

**샘플 파일로 확인**: [샘플 CSV 적재](#샘플-csv-적재)로 master를 적재한 뒤 `재활용_수거_우선순위/SYNCBOX_결과/2026-11-28_00-12/`의 `bin_latest.xlsx`를 `batch_id` 없이 올리면 기간 `2026-11-28 00:00:00`~`12:00:00`, 120행, 오류 0건, `ready: false`(`missing: ["bin_hourly"]`)이고, 받은 `batch_id`로 `bin_hourly.xlsx`를 올리면 344행, `ready: true`입니다. 같은 폴더의 CSV도 결과와 지문이 같습니다. `2026-11-29_00-12/`는 120행·306행입니다.

### 전처리 결과 반영·현재 결과

준비된(`ready: true`) 대기 묶음을 반영하면 그 기간의 `bin_latest`·`bin_hourly` 집계 행과 현재 파일 정보를 **한 트랜잭션**으로 바꿉니다(명세 7.3절). 다른 기간의 결과와 원본 CSV 테이블은 바꾸지 않고, 지난 기간의 집계는 모두 보관합니다(E5).

| API | 권한 | 설명 |
|---|---|---|
| `POST /api/v1/admin/results/batches/{batch_id}/apply` | admin_results apply | 반영. 200 `{outcome(applied·already_applied·superseded), batch(묶음 보기), files: [{result_type, reused}]}`(superseded면 `files: []`). 본인의 만료 전 대기 묶음만(아니면 404 `BATCH_NOT_FOUND`) |
| `GET /api/v1/admin/results/active` | admin_results read | 현재 결과 `{periods: [{period_start, period_end, applied_at, uploaded_at(두 현재 파일 중 늦은 업로드 시각), files: [{result_type, pin_name, file_name, file_format, uploaded_at, row_count}]}]}`, 기간 시작 최신순. 현재 파일만 보여 주고 이전 업로드 목록·파일 열기·다운로드는 없습니다 |
| `POST /api/v1/admin/results/bin-latest/search` | admin_results read | 반영된 최신 상태 행 `{period_start, zone_id?, bin_id?, page, size}` -> `{items, total, page, size}`, zone_id -> bin_id 순 |
| `POST /api/v1/admin/results/bin-hourly/search` | admin_results read | 반영된 시간대 집계 행(본문 같음), zone_id -> bin_id -> hour_start 순 |

**반영 흐름**

1. 두 칸이 모두 차 있고 둘 다 유효해야 합니다. 아니면 400 `BATCH_NOT_READY`(메시지에 빈 칸·오류가 있는 결과 종류). 서버는 반영 직전에 저장된 두 파일 내용을 다시 읽어 업로드 검사를 **다시** 하고(현재 master 기준, 예: 그사이 master에서 수거함의 구역이 바뀜), 오류가 생기면 400 `BATCH_NOT_READY`이며 아무것도 바꾸지 않습니다.
2. **묶음 순서**: 묶음의 순서 키는 두 업로드 중 늦은 쪽의 (서버 업로드 시각, 업로드 ID)입니다(두 번째 유효 파일이 도착한 시각, 같은 초면 UUID v7 업로드 ID가 큰 쪽). 같은 기간에 순서 키가 더 큰 묶음이 이미 반영되어 있으면 현재 결과를 바꾸지 않고 outcome `superseded`입니다. 그 묶음은 `superseded`, 두 업로드의 파일 내용은 지우고 기록만 남깁니다. 같은 기간 반영은 기간별 현재 결과 행(`result_active_periods`)을 `SELECT … FOR UPDATE`로 잠가 직렬화합니다(E6). 그 기간의 첫 반영 두 개가 겹치면 한쪽이 교착으로 롤백된 뒤 서버가 다시 시도하고, 그래도 충돌이 남으면 409 `CONCURRENT_UPDATE`(다시 시도)입니다.
3. **같은 내용 재사용**: 결과 종류별로 새 업로드의 정규화 내용 지문이 그 기간 현재 업로드와 같으면 집계 행을 그대로 두고(행 ID 그대로) 현재 파일 정보(파일명·업로드 시각)만 새 업로드로 바꿉니다(`reused: true`). 두 종류 모두 같으면 outcome `already_applied`('이미 반영됨'), 하나라도 다르면 `applied`입니다. 다른 내용이면 그 기간·종류의 기존 집계 행을 지우고 새 행을 일괄 저장합니다. 파일명·행 순서·CSV/XLSX 형식은 비교에 쓰지 않습니다(같은 내용의 CSV로 XLSX를 다시 반영해도 재사용).
4. 두 종류의 저장과 현재 결과 전환은 한 DB 트랜잭션입니다. 중간에 실패하면 롤백해 현재 결과·집계 행·이전 파일 내용이 그대로이고 묶음은 대기 중으로 남아 다시 반영할 수 있습니다.
5. **상태**: 반영한 묶음은 `applied`, 그 두 업로드는 `APPLIED`(현재 파일, 내용 유지), 밀려난 이전 현재 업로드는 `SUPERSEDED`입니다. 반영·superseded된 묶음도 만료 시각 전까지 `GET .../batches/{batch_id}`로 볼 수 있고 대기 목록에는 나오지 않습니다.
6. **이전 파일 삭제와 재시도**: 전환을 커밋한 뒤 별도 단계에서 밀려난 업로드의 파일 내용을 지우고 `content_deleted_at`을 남깁니다. 이 단계가 실패해도 반영 응답은 성공이고, 주기 작업 `result_content_cleanup`(10분마다, 여러 번 실행해도 결과가 같음)이 대기 칸·현재 파일이 아닌데 내용이 남은 업로드의 내용을 지웁니다. 반영(`APPLY`)·재사용(`REUSE`, 종류마다)·superseded(`SUPERSEDE`)·내용 삭제(`DELETE_CONTENT`, 주기 작업은 작업자 없음)는 묶음 이력에 남습니다.

**반영된 결과 테이블**(다음 화면(대시보드·수거함 목록·상세)이 이 세 테이블만 읽습니다)

- `result_active_periods`: 기간별 현재 결과 1행(`period_start` 고유, 현재 묶음, 결과 종류별 현재 업로드, 묶음 순서 키, 반영 시각·반영자).
- `result_bin_latest`: 결과 헤더 열 + 행을 만든 업로드 ID, `(period_start, bin_id)` 고유, `(period_start, zone_id)` 인덱스. 미확인 수거함의 `fill_pct`·`is_over_threshold`·`measured_at`은 NULL(0으로 바꾸지 않음).
- `result_bin_hourly`: 결과 헤더 열 + 행을 만든 업로드 ID, `(period_start, bin_id, hour_start)` 고유, `(period_start, zone_id)` 인덱스.
- ID·코드·분류 열(`zone_id`·`bin_id`·`bin_type`)은 이진 콜레이션(대소문자 구분), 백분율은 업로드 검사(소수 넷째 자리까지)를 그대로 담는 `DECIMAL(7,4)`입니다.

**행 검색 규칙**: `period_start`는 KST `YYYY-MM-DD HH:mm:ss`(아니면 400 `INVALID_DATETIME`)이고 정시가 아니면 400 `VALIDATION_ERROR`(`field: period_start`)입니다. `zone_id`·`bin_id`는 정확히 일치(대소문자 구분, 앞뒤 공백 제거, 빈 값은 조건 없음)이고 알 수 없는 필드는 400입니다. 항목은 결과 헤더 열 전부이고 수치는 JSON 숫자, 빈값은 null입니다. 그 기간에 현재 결과가 없으면 `items: []`, `total: 0`입니다.

**샘플 파일로 확인**: 11/28 XLSX 두 파일 묶음을 반영하면 outcome `applied`, 최신 상태 120행(미확인 12행, 초과 10행)·시간대 344행이 생깁니다. 같은 기간의 CSV 두 파일로 새 묶음을 만들면 두 칸의 `same_as_active`가 true이고, 반영하면 `already_applied`로 행은 그대로 두고 현재 파일명만 CSV로 바뀝니다. 11/29 묶음을 반영하면 그 기간에 120·306행이 생기고 11/28 결과는 그대로입니다.

### 대시보드

반영된 **현재 결과**(`result_active_periods`·`result_bin_latest`·`result_bin_hourly`)만 읽어 KPI 2개, 구역별 상세, 차트 2개(구역별 초과 건수, 선택 수거함의 시간대별 평균 적재율)의 데이터를 줍니다(명세 4절·7.4절·7.5절). 원본 CSV 테이블은 읽지 않습니다. 사용자 경로와 관리자 경로의 요청·응답 형태는 같고 **데이터 범위만** 다릅니다(K6).

| API | 권한 | 설명 |
|---|---|---|
| `GET /api/v1/dashboard/filters` | `user` 역할, dashboard read | 필터(아래). 관리자 역할은 403(사용자 영역 메뉴) |
| `POST /api/v1/dashboard/summary` | `user` 역할, dashboard read | 요약 `{period_start, zone_id?}` |
| `POST /api/v1/dashboard/bin-hourly` | `user` 역할, dashboard read | 선택 수거함 차트 `{period_start, bin_id}` |
| `GET /api/v1/admin/dashboard/filters` | 관리자 3역할, admin_dashboard read | 필터. `user`는 403 |
| `POST /api/v1/admin/dashboard/summary` | 관리자 3역할, admin_dashboard read | 요약 |
| `POST /api/v1/admin/dashboard/bin-hourly` | 관리자 3역할, admin_dashboard read | 선택 수거함 차트 |

- **데이터 범위**: 관리자는 전체, 사용자는 배정된 담당 구역만입니다. 범위는 매 요청 `app.zones.service.get_zone_scope`로 DB에서 읽으므로(K10) 배정을 바꾸면 다음 요청부터 바로 반영됩니다. 사용자 응답에는 담당 밖 구역·수거함 정보가 들어가지 않습니다. 담당 구역이 없는 사용자는 filters `zones: []`, summary `result: null`입니다(화면은 '담당 구역이 없습니다'). 범위 조건·입력 검사는 `app/zones/scope.py`(`zone_condition`·`scoped_zones`·`require_zone`·`require_bin`), 기간 본문은 `app/results/period.py`(`PeriodStartRequest`)에 두어 수거함 목록·상세(⑦-2)가 같이 씁니다.
- **기간**(7.3절): 본문은 `period_start` 하나(KST `YYYY-MM-DD HH:mm:ss`, 정시)이고 `period_end = period_start + 12시간`을 서버가 계산합니다. 형식 위반(`T` 구분자·날짜만·null 등)은 400 `INVALID_DATETIME`, 정시가 아니거나 `period_end`가 날짜 범위를 넘으면(`9999-12-31 12:00:00` 이후, 가장 늦은 시작은 `9999-12-31 11:00:00`) 400 `VALIDATION_ERROR`(모두 `field: period_start`). 그 기간의 현재 결과 행만 씁니다.
- **filters** -> `{scope: "all"|"assigned", zones: [{zone_id, zone_name}], periods: [{period_start, period_end, uploaded_at}], default_period_start}`. `zones`는 관리자면 raw_bins의 전체 구역, 사용자면 담당 구역(이름은 raw_bins, zone_id 순). `periods`는 현재 결과가 있는 기간(시작 최신순, `uploaded_at`은 그 기간 현재 두 파일의 업로드 시각 중 늦은 값). `default_period_start`(첫 화면 기본 기간, R3)는 **가장 최근에 반영한** 기간(`applied_at`이 가장 늦은, 같으면 `period_start`가 늦은 기간)이고 현재 결과가 없으면 null입니다. 예: 11/28 -> 11/29 순서로 반영하면 11/29, 그 뒤 11/28을 다른 내용으로 다시 반영하면 11/28.
- **summary** `{period_start, zone_id: string|null}` -> `{period_start, period_end, result}`. `result`는 null(범위와 `zone_id` 조건의 최신 상태 행이 없음, 현재 결과가 없는 기간 포함) 또는 `{files: [{result_type, file_name, uploaded_at}](bin_latest, bin_hourly 순, 그 기간 현재 파일), bin_count, over_bin_count, unknown_bin_count, measurement_count, over_count, over_rate_pct, zones: [{zone_id, zone_name, 같은 지표}](zone_id 순), bins: [{bin_id, bin_name, zone_id, zone_name, threshold_pct}](zone_id -> bin_id 순)}`입니다. `zones`는 범위 안 최신 상태·시간대 집계 행이 있는 구역이고 구역 합계가 전체 값과 같습니다. `zones`·`bins`의 이름·경보 기준은 그 기간 결과 행의 값입니다. `zone_id`는 정확히 일치(앞뒤 공백 제거, null·빈 값은 범위 전체)이고 raw_bins에 없거나 사용자의 담당 구역이 아니면 400 `VALIDATION_ERROR`(`field: zone_id`, 두 경우 같은 응답)입니다. **기간 비교**는 화면이 summary를 두 기간으로 두 번 불러 계산합니다(별도 API 없음).
- **bin-hourly** `{period_start, bin_id}` -> `{period_start, period_end, bin: {bin_id, bin_name, zone_id, zone_name, threshold_pct}, points: [{hour_start, measurement_count, over_count, avg_fill_pct}]}`. `bin`은 raw_bins(master)의 값, `points`는 그 기간 현재 시간대 집계 행(hour_start 순)입니다. 관측이 없는 시간대는 행이 없고(0으로 채우지 않음), 현재 결과가 없는 기간은 `points: []`입니다. `bin_id`는 정확히 일치이고 raw_bins에 없거나 담당 구역 밖이면 400 `VALIDATION_ERROR`(`field: bin_id`, 두 경우 같은 응답)입니다.
- 수치는 JSON 숫자(DECIMAL도 문자열이 아님), 빈값은 null, 시각은 KST 문자열입니다. 알 수 없는 필드는 400입니다.

**지표 정의**(명세 4절·7.5절, 범위와 `zone_id` 조건 안의 행)

| 지표 | 정의 |
|---|---|
| `bin_count` | 최신 상태(`bin_latest`) 행 수 |
| `over_bin_count` | **KPI 1** · 현재 경보 기준을 넘은 수거함 수 = `is_over_threshold = 1`인 행 수(초과로 표시된 수거함만) |
| `unknown_bin_count` | 미확인 수거함 수 = `is_over_threshold`가 비어 있는 행 수. 미확인은 0이나 정상으로 세지 않습니다 |
| `measurement_count` | 유효 관측 건수 = 시간대 집계(`bin_hourly`)의 `measurement_count` 합 |
| `over_count` | **KPI 2** · 기간 내 초과 관측 건수 = `bin_hourly`의 `over_count` 합 |
| `over_rate_pct` | 초과 관측률 = `over_count / measurement_count × 100`(반올림하지 않음, 표시 자릿수는 화면). `measurement_count`가 0이면 null |

KPI 1(수거함 수, 최신 상태)과 KPI 2(관측 건수, 기간 내 전체)는 단위가 다르므로 화면에서 따로 표시합니다.

**샘플 파일로 확인**: master를 적재하고 11/28·11/29 묶음을 반영하면 관리자 filters는 구역 15개, 기간 2개(11/29 먼저)입니다. 11/28 summary(zone_id null)는 `bin_count` 120, `over_bin_count` 10, `unknown_bin_count` 12, `measurement_count` 393, `over_count` 21(초과 관측률 약 5.34%)이고, 11/29는 120·9·13·343·30입니다. 11/28 `B004`의 bin-hourly는 01·02·09시 3개 점, 경보 기준 90입니다.

### 수거함 목록·상세·점검 요청

반영된 **현재 결과**의 최신 상태 행(`result_bin_latest`)으로 수거함 목록(수거 권장·전체·미확인 탭, 검색·정렬·페이지)과 상세(기준 정보·최신 상태·시간대 추이·점검 요청)를 주고, 사용자가 상세에서 수거 점검 요청을 등록합니다(명세 4절 목록·상세·결과 탐색·점검 요청, '화면 표시 기준'의 R1·R8, 7.4절, 7.5절, 8절). 사용자 경로와 관리자 경로의 형태는 같고 **데이터 범위만** 다릅니다(관리자 전체, 사용자 담당 구역, 매 요청 DB, K6·K10). 기간 본문·검증은 대시보드와 같습니다(`period_start`, 형식 위반 400 `INVALID_DATETIME`, 정시 아님·상한 400 `VALIDATION_ERROR`).

| API | 권한 | 설명 |
|---|---|---|
| `GET /api/v1/bins/filters` | `user` 역할, bins read | 대시보드 filters 필드 + `bin_types`. 관리자 역할은 403 |
| `POST /api/v1/bins/list` | `user` 역할, bins read | 목록(아래) |
| `POST /api/v1/bins/detail` | `user` 역할, bins read | 상세 `{period_start, bin_id}` |
| `POST /api/v1/bins/inspection-requests` | `user` 역할, bins create | 점검 요청 등록 `{bin_id, reason}` -> 201 |
| `GET /api/v1/admin/bins/filters` | 관리자 3역할, admin_bins read | 필터(전체). `user`는 403 |
| `POST /api/v1/admin/bins/list` | 관리자 3역할, admin_bins read | 목록(전체) |
| `POST /api/v1/admin/bins/detail` | 관리자 3역할, admin_bins read | 상세(전체, `my_requests`는 항상 `[]`) |

- **filters** -> `{scope, zones, periods, default_period_start, bin_types}`. 앞 네 필드는 대시보드 filters와 같고, `bin_types`는 범위 안 raw_bins의 수거함 유형(문자열 오름차순, 샘플은 `종이팩`·`투명페트병`)입니다.
- **list** `{period_start, zone_id: string|null, bin_type: string|null, tab: "recommended"|"all"|"unknown", status: "over"|"normal"|null, keyword: string|null, sort: {key, direction: "asc"|"desc"}|null, page, size}` -> `{period_start, period_end, result: null | {files, counts: {recommended, all, unknown}, items, total, page, size}}`. 행은 `{bin_id, bin_name, zone_id, zone_name, bin_type, fill_pct, threshold_pct, excess_pct, is_over_threshold, measured_at, last_collected_at, has_open_request}`이고 값은 그 기간 현재 최신 상태 행입니다(`excess_pct = fill_pct − threshold_pct`, 미확인은 null, 수치는 JSON 숫자).
  - `result`는 범위 ∩ `zone_id` ∩ `bin_type` 조건의 최신 상태 행이 없으면(현재 결과가 없는 기간 포함) null입니다. `counts`는 탭·status·정렬·페이지를 뺀 조건(범위·`zone_id`·`bin_type`·`keyword`)의 탭별 건수, `total`은 선택한 탭(과 status)의 건수입니다.
  - **탭**: `recommended`(기본, 수거 권장, R1) = `is_over_threshold` 1만, 정렬은 **excess_pct desc -> fill_pct desc -> bin_id asc로 고정**(sort 무시). `all` = 0·1(미확인 제외), `status` over면 1만·normal이면 0만(다른 탭에서는 status 무시). `unknown`(미확인, R8) = `is_over_threshold` NULL만.
  - **정렬**: `key`는 `bin_id`·`bin_name`·`zone`(zone_name -> zone_id)·`fill_pct`·`excess_pct`·`measured_at`·`last_collected_at`. sort null이면 bin_id asc. **NULL 값은 방향과 무관하게 맨 뒤**, 동점은 bin_id asc. `unknown` 탭은 `bin_id`·`bin_name`·`zone`·`last_collected_at`만 허용(그 밖은 400 `field: sort`).
  - **검색·페이지**: `keyword`는 앞뒤 공백 제거 후 빈 값이면 조건 없음, 50자 이하, bin_id·bin_name 부분 일치(대소문자 무시, `%`·`_`는 문자 그대로). `page`는 1 이상, `size`는 10·20·50만. `page`가 마지막 쪽보다 크면 마지막 쪽으로 보정하고 응답 `page`가 보정값입니다(total 0이면 page 1, items `[]`).
  - 입력 오류는 400 `VALIDATION_ERROR`와 `field`(period_start·zone_id(범위 밖·없음)·bin_type(범위 안 유형이 아님)·tab·status·keyword·sort·page·size)입니다.
- **detail** `{period_start, bin_id}` -> `{period_start, period_end, bin: {bin_id, bin_name, zone_id, zone_name, bin_type, threshold_pct}(raw_bins), latest: null|{fill_pct, excess_pct, is_over_threshold, measured_at, last_collected_at}, files, points, inspection: {has_open_request, my_requests}}`. `latest`는 그 기간 현재 최신 상태 행이 없으면 null(미확인 수거함은 객체 안 값이 null), `files`·`points`(대시보드 bin-hourly와 같음)는 현재 결과가 없으면 `[]`입니다. `my_requests`는 요청자 본인의 그 수거함 요청(최신순, 관리자 경로는 `[]`). raw_bins에 없거나 범위 밖이면 404 `BIN_NOT_FOUND`(두 경우 같은 응답)입니다.
- **점검 요청 등록**(R6·R7) `{bin_id, reason}` -> 201 `{request_id, bin_id, reason, status: "received", result: null, result_reason: null, created_at, processed_at: null}`. `reason`은 앞뒤 공백 제거 후 1~500자(아니면 400 `field: reason`), `bin_id`가 raw_bins에 없거나 담당 구역 밖이면 400 `field: bin_id`. 같은 수거함에 누구의 것이든 **처리 중**(`received`·`reviewing`) 요청이 있으면 409 `INSPECTION_REQUEST_OPEN`(수거함당 1건)입니다. 등록은 이력(`inspection_request_history`, 작업 `CREATE`)에 남고 알림은 보내지 않습니다.
  - 동시 요청: 새 트랜잭션의 첫 문장으로 raw_bins의 그 수거함 행을 잠그고(`FOR UPDATE`, 잠금 충돌은 `retry_on_conflict`로 다시 시도) 처리 중 요청을 조회합니다. 마지막 방어선으로 처리 중일 때만 bin_id 값을 갖는 생성 열 `open_bin_id`의 고유 제약이 처리 중 요청 2건을 DB에서 막습니다(위반도 409).
  - 테이블(`0007`): `inspection_requests`(bin_id, 요청 당시 zone_id, 요청자, reason, status `received|reviewing|done|on_hold`, result `collection_needed|site_check_needed|on_hold|NULL`, result_reason, version(1부터, 관리자 처리의 동시 수정 검사용), created_at·updated_at, processed_by·processed_at). 상태·결과는 문자열 열입니다. 관리자의 요청 처리(상태 변경·결과 입력)는 아래 [조치 요청 관리](#조치-요청-관리)의 상태 변경 API입니다. 완료·보류가 되면 처리 중이 아니므로 같은 수거함에 새 요청을 등록할 수 있습니다.

**샘플 파일로 확인**: 11/28 관리자 list는 `counts` `{recommended: 10, all: 108, unknown: 12}`이고, all 탭 status over 10·normal 98입니다.

### 조치 요청 관리

관리자가 사용자의 수거 점검 요청을 상태·수거함으로 검색하고, 요청 수거함의 기준 정보·최근 측정 상태·처리 이력을 확인하며, 요청을 접수 -> 검토 중 -> 완료 또는 보류로 바꾸고 처리 결과·사유·처리자·시각을 기록합니다(명세 '관리자 요청 처리와 권한 이력', 7.4절 R4, 8절). 관리자는 담당 구역 제한 없이 **전체** 요청을 봅니다. 권한은 매 요청 DB에서 읽습니다(K10).

| API | 권한 | 설명 |
|---|---|---|
| `POST /api/v1/admin/requests/list` | 관리자 3역할, admin_requests read | 요청 목록(아래). `user`는 403, 미인증 401 |
| `GET /api/v1/admin/requests/{request_id}` | 관리자 3역할, admin_requests read | 요청 상세(아래) |
| `PUT /api/v1/admin/requests/{request_id}/status` | 관리자 3역할, admin_requests status | 상태 변경(아래). `user`는 403, 미인증 401 |

- **list** `{status: "received"|"reviewing"|"done"|"on_hold"|null, keyword: string|null, page, size}` -> `{items, total, page, size}`. `status` null이면 전체입니다. `keyword`는 앞뒤 공백 제거 후 빈 값이면 조건 없음, 50자 이하이고 요청 대상 수거함의 bin_id·bin_name 부분 일치(대소문자 무시, `%`·`_`는 문자 그대로, 수거함 목록과 같은 조건)입니다. 정렬은 **created_at desc -> request id desc로 고정**, `page` 1~100000·`size` 1~100(기본 1·20, 공통 목록 계약)입니다.
  - 행 `{request_id, bin_id, bin_name, zone_id, zone_name, reason, status, result, result_reason, requester: {member_id, login_id, display_name}, created_at, updated_at, processed_by: null|{member_id, login_id, display_name}, processed_at, version}`. `zone_id`는 요청 당시 구역, `bin_name`·`zone_name`은 raw_bins 값입니다. 처리 전에는 `result`·`result_reason`·`processed_by`·`processed_at`이 null입니다. 요청자·처리자가 삭제된(소프트 삭제) 회원이어도 값을 그대로 보여 줍니다. `version`은 상태 변경 때 보낼 동시 수정 검사 값입니다.
  - 입력 오류는 400 `VALIDATION_ERROR`와 `field`(`status` 허용 밖 값, `keyword` 51자 이상, `page`·`size` 범위 밖, 알 수 없는 필드)입니다.
- **detail** -> 목록 행 필드 + `bin: {bin_id, bin_name, zone_id, zone_name, bin_type, threshold_pct}`(현재 raw_bins) + `latest: null|{period_start, period_end, fill_pct, excess_pct, is_over_threshold, measured_at, last_collected_at}` + `history: [{action, from_status, to_status, result, reason, version, actor: {member_id, login_id, display_name}, created_at}]`.
  - `latest`는 **가장 최근에 반영한 기간**(대시보드 filters의 `default_period_start`와 같은 규칙: `applied_at`이 가장 늦은 기간)의 현재 결과에서 그 수거함 최신 상태 행입니다. 현재 결과가 없거나 그 기간 결과에 수거함 행이 없으면 null, 미확인 수거함은 객체 안 `fill_pct`·`excess_pct`·`is_over_threshold`가 null입니다(`excess_pct = fill_pct − threshold_pct`, 수치는 JSON 숫자).
  - `history`는 요청 이력(`inspection_request_history`)을 오래된 것부터(created_at asc -> id asc) 주고, 사용자 등록(`CREATE`) 행을 포함합니다.
  - `request_id`가 UUID 형식이 아니면 400 `VALIDATION_ERROR`(`field: request_id`), 없으면 404 `INSPECTION_REQUEST_NOT_FOUND`입니다.
- **상태 변경** `PUT /{request_id}/status` `{status: "reviewing"|"done"|"on_hold", result: "collection_needed"|"site_check_needed"|"on_hold"|null, result_reason: string|null, version: integer}` -> 200 바뀐 직후의 **상세**(위 detail과 같은 형태, `history`에 새 행 포함, 커밋 전 같은 트랜잭션에서 읽으므로 그 사이 다른 관리자의 변경이 섞이지 않음). 권한은 메뉴 `admin_requests`의 **status** 실행권입니다(관리자 3역할 기본 부여, 회수하면 상태 변경만 403이고 list·detail(read)은 그대로, 매 요청 DB, K10).
  - **전환표**(`app/inspections/constants.py`의 `ALLOWED_TRANSITIONS`): `received -> reviewing`, `reviewing -> done`, `reviewing -> on_hold`만 허용합니다. `done`·`on_hold`는 마지막 상태입니다. 그 밖(같은 상태로, received에서 바로 done·on_hold, done·on_hold에서 어디로든)은 409 `INSPECTION_INVALID_TRANSITION`입니다.
  - **결과·사유**: `done`·`on_hold`에는 `result`(상태와 독립 항목, 세 값 중 아무거나)와 `result_reason`(앞뒤 공백 제거 후 1~500자, 공백 제거값을 저장)이 필수이고, `reviewing`에는 둘 다 null(또는 생략)이어야 합니다.
  - **입력 오류**는 400 `VALIDATION_ERROR`와 `field`: `status`(세 값 밖, `received` 포함, 누락), `version`(누락·1 미만·JSON 정수가 아님: 문자열 `"1"`·불리언·`1.0`도 400), `result`(done·on_hold에 없음, reviewing에 보냄, 허용 밖 값), `result_reason`(done·on_hold에 없음·공백뿐·501자 이상, reviewing에 보냄), 알 수 없는 필드, `request_id`(UUID 형식 아님). 없는 요청은 404 `INSPECTION_REQUEST_NOT_FOUND`입니다.
  - **판정 순서**: 본문·path 400 -> 404 -> 본문 `version`이 DB와 다르면 409 `INSPECTION_VERSION_CONFLICT` -> 허용되지 않는 전환 409 `INSPECTION_INVALID_TRANSITION`. 두 409의 본문은 `{code, message, current}`이고 `current`는 판정 시점 DB의 현재 요청(목록 행 형태: status·result·result_reason·processed_by·processed_at·version 등)입니다(OpenAPI 스키마 `InspectionRequestConflictResponse`). 다른 모든 오류 본문은 공통 `ErrorResponse` 그대로입니다. 오류면 DB는 바뀌지 않습니다.
  - **기록**: 성공하면 한 트랜잭션에서 status·result·result_reason(reviewing이면 둘 다 null)을 바꾸고 `version`을 1 올리며 `updated_at`·`processed_at` = 지금, `processed_by` = 작업 관리자로 씁니다(바꿀 때마다 갱신). 같은 트랜잭션에서 이력(`inspection_request_history`, 작업 `STATUS_CHANGE`, from/to 상태·result·reason(= result_reason, reviewing은 null)·변경 뒤 version·작업자·시각)을 남깁니다.
  - **동시성**: 권한 검사용 조회 트랜잭션을 끝내고 새 트랜잭션의 첫 문장으로 요청 행을 잠근(`SELECT … FOR UPDATE`) 뒤 version·전환을 판정하고 씁니다(잠금 충돌은 `retry_on_conflict`로 처음부터 다시). 같은 version으로 두 관리자가 동시에 바꾸면 정확히 하나만 200이고, 다른 하나는 409 `INSPECTION_VERSION_CONFLICT`와 앞 요청이 커밋한 상태의 `current`를 받습니다.
  - **완료·보류 뒤**: 처리 중(received·reviewing)이 아니므로 같은 수거함에 사용자가 새 요청을 등록할 수 있고(검토 중에는 여전히 409 `INSPECTION_REQUEST_OPEN`), 사용자 수거함 상세 `my_requests`에 바뀐 status·result·result_reason·processed_at이 보이며 목록 `has_open_request`는 false입니다. 알림은 보내지 않습니다.

### API 공통 계약

- 오류 응답: `{"code": "...", "message": "..."}`, 고칠 수 있는 오류에는 `field` 또는 `row`가 붙습니다. 입력 검증 실패는 422가 아니라 **400**입니다. 서버 내부 오류는 `{"code": "INTERNAL_ERROR", "message": "...", "trace_id": "..."}`만 줍니다. 오류 코드표는 `backend/app/core/errors.py`의 `ERROR_CATALOG`입니다.
- 동시 수정: 같은 정보를 동시에 바꾸는 요청이 DB 잠금 충돌(교착·잠금 대기 초과·MariaDB 스냅숏 충돌 1020)로 처리되지 못하면 500이 아니라 409 `CONCURRENT_UPDATE`를 줍니다. 아무것도 바뀌지 않았으므로 같은 요청을 다시 보내면 됩니다. 로그아웃·토큰 갱신·시드 명령은 서버가 먼저 몇 번 다시 시도합니다.
- 날짜·시간: 입력·응답 모두 `YYYY-MM-DD HH:mm:ss`(KST). 다른 형식은 400 `INVALID_DATETIME`. 범위는 `시작 <= 값 < 종료`이고 시작 >= 종료면 400 `INVALID_RANGE`.
- 목록: 조회 조건과 `page`(1~100000)·`size`(1~100)를 POST 본문으로 받고, `{items, total, page, size}`로 응답합니다.

### 백엔드 구조

```
backend/
├── main.py                # ASGI 진입점(app)
├── gunicorn.conf.py       # gunicorn 마스터 로그를 앱 로그 파일로 보냄
├── app/
│   ├── factory.py         # 앱 조립(로깅·CORS·추적 ID·오류 처리기·라우터·스케줄러)
│   ├── api.py             # /api/v1 라우터 모음(관리자 API는 /api/v1/admin 아래)
│   ├── models.py          # Alembic이 보는 모델 모음
│   ├── jobs.py            # 주기 작업 등록 지점
│   ├── cli.py             # 콘솔 명령: seed(역할·메뉴·기본 권한·기본 위임), create-superadmin, load-raw
│   ├── core/              # 설정·DB·ORM 믹스인·오류·KST·목록·로그·스케줄러·시계·암호화 공통 모듈
│   ├── health/            # 기능 폴더 예: router·service·repository·schemas
│   ├── auth/              # 가입·사용자/관리자 로그인·토큰 쿠키·로그아웃·인증 의존성
│   ├── members/           # 역할·회원·회원 이력 모델, 입력 규칙, 회원 생성, API 표현 값
│   ├── me/                # 내 정보 조회·수정, 비밀번호 변경, 임시 비밀번호 변경
│   ├── permissions/       # 메뉴·권한 카탈로그, require_permission, 권한·메뉴·위임·이력 API
│   ├── admin_members/     # 관리자 회원 관리: 검색·상세·등록·수정·상태·역할·삭제·임시 비밀번호·이력·담당 구역
│   ├── raw_data/          # 원본 CSV 적재(loader)·적재 기록·별도 데이터 관리 조회 API
│   ├── results/           # 전처리 결과: 파일 읽기(reader)·검사(validation)·대기 묶음·오류 행 CSV·만료 작업, 반영(apply)·현재 결과 조회(current)·이전 파일 삭제 작업, 조회 기간 본문(period)
│   ├── dashboard/         # 대시보드: 필터·요약(KPI·구역별 값)·선택 수거함 시간대 차트(사용자 담당 구역·관리자 전체)
│   ├── bins/              # 수거함 목록(탭·검색·정렬·페이지)·상세(사용자 담당 구역·관리자 전체)
│   ├── inspections/       # 점검 요청 테이블·이력, 사용자 점검 요청 등록, 관리자 조치 요청 목록·상세(admin_router·admin_service)
│   └── zones/             # 구역 목록, 회원-구역 테이블, 담당 구역 범위(get_zone_scope)·범위 조건과 입력 검사(scope)
├── alembic/               # 마이그레이션
├── scripts/               # init_env.py(.env 생성), setup_local_db.py(DB·계정 준비)
└── tests/                 # pytest + TestClient (conftest.py에 client·db_session 픽스처)
```

### CI

`.github/workflows/backend.yml`이 MariaDB 12.3 서비스 컨테이너(로컬과 같은 버전)를 띄우고 더미 비밀값 환경 변수로 `uv sync`, `ruff check`, `ruff format --check`, `pytest -q`를 `backend/`에서 실행합니다.

---

## 프런트엔드 (React)

React 19 + TypeScript + Redux Toolkit(RTK Query) + React Router + Vite 앱입니다. 차트는 Recharts, 글꼴은 Pretendard(npm 번들, 외부 CDN 없음)를 씁니다.

### 사전 요구

- Node.js 24와 npm
- 실제 API로 쓰려면 위 [백엔드](#백엔드-fastapi)가 http://localhost:8000 에서 실행 중이어야 합니다. 목 API 모드는 백엔드 없이 화면만 띄웁니다.

아래 명령은 모두 `frontend/` 폴더에서 실행합니다.

```bash
cd frontend
```

### 1. 의존성 설치

```bash
npm ci
```

### 2. 환경 변수(`.env`)

`frontend/.env.example`을 `frontend/.env`로 복사해서 씁니다. 파일이 없으면 아래 기본값을 씁니다.

| 변수 | 기본값 | 설명 |
|---|---|---|
| `VITE_API_BASE_URL` | `http://localhost:8000` | API 서버 기본 주소. 경로는 앱이 `/api/v1/…`을 붙입니다. |
| `VITE_API_MOCK` | (비어 있음 = 목 API 켬) | 개발 서버에서 MSW 목 API를 쓸지 정합니다. **`false`로 두어야 실제 백엔드를 호출합니다.** 프로덕션 빌드에서는 값과 상관없이 항상 꺼집니다. |

실제 백엔드와 함께 시연할 때의 `frontend/.env`:

```bash
VITE_API_BASE_URL=http://localhost:8000
VITE_API_MOCK=false
```

- 브라우저 주소(http://localhost:5173)와 API 주소는 모두 `localhost`로 맞춥니다. `127.0.0.1`과 섞으면 출처가 달라져 CORS·쿠키가 동작하지 않습니다([CORS·쿠키 메모](#cors쿠키-메모)).
- `VITE_`로 시작하는 값은 빌드 결과에 그대로 들어가므로 비밀값을 넣지 않습니다.

### 3. 실행

```bash
npm run dev        # http://localhost:5173 (포트가 사용 중이면 다른 포트로 바꾸지 않고 종료)
```

| 영역 | 첫 주소 | 로그인할 계정 |
|---|---|---|
| 사용자 | http://localhost:5173/login | 회원 가입(`/signup`)한 계정 또는 관리자가 등록한 계정(역할 `user`) |
| 관리자 | http://localhost:5173/admin/login | 최고관리자([최초 관리자 생성](#최초-관리자-생성))와 관리자가 등록·역할을 바꾼 관리자 계정 |

프로덕션 빌드로 확인하려면 `npm run build` 뒤 `npx vite preview --port 5173 --strictPort`로 `dist/`를 띄웁니다(목 API 없음, 항상 실제 백엔드 호출).

### 목 API 모드(백엔드 없이 화면 확인)

`VITE_API_MOCK`을 비워 두고 `npm run dev`를 실행하면 브라우저 안의 MSW 목 API(`src/mocks/`)가 백엔드 계약대로 응답합니다. 데이터는 샘플 CSV(구역 15개·수거함 120개)와 2개 기간을 본뜬 가상 값이며 브라우저 메모리에만 있어, **새로 고침하면 로그인과 변경 내용이 초기화됩니다.**

| 아이디 | 비밀번호 | 역할·용도 |
|---|---|---|
| `mock-superadmin` | `mock-admin-pass` | 최고관리자(관리자 로그인) |
| `mock-midadmin` | `mock-midadmin-pass` | 중간관리자(관리자 로그인) |
| `mock-admin01` | `mock-admin01-pass` | 일반 관리자(관리자 로그인) |
| `mock-user01` | `mock-user-pass` | 사용자(담당 구역 `PZ001`·`PZ002`·`PZ005`) |
| `mock-user02` | `mock-user02-pass` | 사용자(담당 구역 없음) |
| `mock-temp01` | `mock-temp-pass` | 임시 비밀번호 사용자(로그인 뒤 비밀번호 변경 화면으로 이동) |

목 계정과 비밀번호는 목 API 안에서만 쓰는 예시 값이며 실제 백엔드에는 없습니다.

### 화면

메뉴는 서버가 준 2단계 메뉴(역할·권한에 따라 다름)를 그대로 보여 줍니다. 권한이 없는 메뉴 주소는 403, 없는 주소는 404 화면입니다.

| 영역 | 화면 | 주소 |
|---|---|---|
| 공통 | 로그인·회원 가입·임시 비밀번호 변경 | `/login`, `/admin/login`, `/signup`, `/password/change-required` |
| 사용자 | 홈·대시보드·수거함 목록·상세(점검 요청) | `/`, `/dashboard`, `/bins`, `/bins/:binId` |
| 사용자 | 내 정보·비밀번호 변경 | `/me`, `/me/password` |
| 관리자 | 대시보드·수거함 목록·상세 | `/admin/dashboard`, `/admin/bins`, `/admin/bins/:binId` |
| 관리자 | 조치 요청 관리(목록·상세·상태 변경) | `/admin/requests`, `/admin/requests/:requestId` |
| 관리자 | 전처리 결과 관리(업로드·검증·반영·오류 행 CSV·현재 결과) | `/admin/results` |
| 관리자 | 별도 데이터 관리(원본 CSV 조회) | `/admin/raw-data` |
| 관리자 | 회원 관리(목록·등록·상세·담당 구역·임시 비밀번호) | `/admin/members`, `/admin/members/new`, `/admin/members/:memberId` |
| 관리자 | 권한·메뉴 관리(역할별 권한·위임·권한 이력·메뉴 설정) | `/admin/permissions?tab=roles·delegations·history·menus` |
| 관리자 | 내 정보·비밀번호 변경 | `/admin/me`, `/admin/me/password` |

- 화면 폭 768px 이하에서는 한 열로 쌓고, 메뉴는 본문 위 가로 한 줄(좌우로 넘김)로 바뀝니다. 표는 넘치면 표 상자 안에서 가로로 스크롤합니다.
- 디자인은 Expo 디자인 시스템(흰 바탕·본문 `#171717`·보조 `#60646C`·검정 주 버튼)을 따르고, 경고색은 명세 값 `#B45309`를 씁니다. 상태는 색과 글자·기호(●·▲·?)를 함께 표시합니다.

### 아이콘 출처

수거함 유형을 구분하는 아이콘 2개를 씁니다(U8). 화면에는 아이콘과 유형 이름을 함께 표시합니다.

| 유형 | 아이콘 | 출처·라이선스 | 사용 위치 |
|---|---|---|---|
| 종이팩 | `milk`(outline) | [Tabler Icons](https://tabler.io/icons) 3.55.0, MIT | 수거함 목록·상세, 조치 요청 상세, 전처리 결과 관리 '최신 상태 행'의 유형 칸 |
| 투명페트병 | `bottle`(outline) | [Tabler Icons](https://tabler.io/icons) 3.55.0, MIT | 위와 같음 |

SVG 경로는 `frontend/src/features/bins/BinTypeLabel.tsx`에 옮겨 두었고(패키지 의존성 없음), MIT 라이선스 전문은 `frontend/THIRD_PARTY_NOTICES.md`에 있습니다.

### 테스트·린트·빌드

```bash
npm run lint       # eslint
npx tsc -b         # 타입 검사
npx vitest run     # 단위·화면 테스트(jsdom + Testing Library + MSW)
npm run build      # tsc -b 후 vite build → dist/ (목 서비스 워커 파일은 빌드 결과에서 지움)
```

### API 타입(openapi 생성)

API 요청·응답 타입은 백엔드 OpenAPI 문서에서 생성합니다. 커밋한 스냅숏 `frontend/openapi.json`에서 `src/api/generated/schema.ts`를 만들고, 앱 코드는 `src/api/types.ts`의 이름으로 가져다 씁니다. 생성 파일은 직접 고치지 않습니다.

```bash
npm run api:export   # ../backend에서 uv로 openapi를 읽어 openapi.json 갱신(서버 실행 불필요, uv 필요)
npm run api:types    # openapi.json → src/api/generated/schema.ts 생성
npm run api:check    # 생성 결과가 커밋된 schema.ts와 같은지 검사(백엔드·uv 불필요, CI에서 실행)
```

백엔드 계약을 바꾸면 `api:export` → `api:types` 순서로 실행하고 `openapi.json`과 `schema.ts`를 함께 커밋합니다.

### 프런트엔드 구조

```
frontend/
├── openapi.json           # 백엔드 OpenAPI 스냅숏(타입 생성 입력)
├── scripts/               # api:export·api:types·api:check 스크립트
└── src/
    ├── api/               # RTK Query 기본 설정(쿠키 인증·401 갱신·오류 변환), generated/(생성 타입), types.ts
    ├── app/               # 스토어·앱 루트(세션 복원·로그아웃 동기화)
    ├── components/        # 공통 레이아웃(헤더·사이드바)·폼·상태 배지·페이지 이동·스피너·오류 안내
    ├── features/          # 화면별 기능: auth, account, dashboard, bins, requests, results, rawData, members, permissions
    ├── mocks/             # MSW 목 API(개발 서버·테스트 공용)
    ├── routes/            # 경로·영역·메뉴 기반 가드
    ├── pages/             # 홈·403·404·준비 중
    ├── lib/               # KST 날짜·공백 처리 등 도우미
    └── styles/global.css  # 디자인 토큰과 전역 스타일
```

### CI

`.github/workflows/frontend.yml`이 Node 24에서 `npm ci`, `npm run lint`, `npx tsc -b`, `npm run api:check`, `npx vitest run`, `npm run build`를 `frontend/`에서 실행합니다.

---

## 최초 관리자 생성과 샘플 CSV 적재

### 최초 관리자 생성

마이그레이션(`uv run alembic upgrade head`) 뒤 `backend/`에서 실행합니다. 두 명령 모두 `.env`의 `DATABASE_URL`(개발 DB)에 씁니다.

```bash
cd backend

# 1) 시드: 역할 4개, 메뉴 19개(2단계), 기본 권한, 기본 위임([권한·메뉴](#권한메뉴) 참고).
#    여러 번(동시에) 실행해도 결과가 같고, 관리자가 바꾼 메뉴·권한·위임은 덮어쓰지 않습니다.
uv run python -m app.cli seed

# 2) 최초 최고관리자 1명 생성: 콘솔에서 아이디·표시 이름·이메일·비밀번호(getpass, 두 번)를 묻습니다.
uv run python -m app.cli create-superadmin
```

- 콘솔 대신 환경 변수로 넘길 수도 있습니다: `SUPERADMIN_LOGIN_ID`, `SUPERADMIN_DISPLAY_NAME`, `SUPERADMIN_EMAIL`, `SUPERADMIN_PASSWORD`. 없는 값만 콘솔에서 묻고, 콘솔이 아닌 곳(파이프·CI)에서 값이 빠지면 종료 코드 2로 끝납니다. 비밀번호를 환경 변수로 넘겼다면 실행 뒤 셸 기록·환경에서 지우세요(`.env`에는 넣지 않습니다).
- 가입과 같은 규칙으로 검증합니다(아이디 영문·숫자·`_`·`-` 4~20자, 이메일, 비밀번호 12~128자). 기본 비밀번호는 없고, 평문 비밀번호는 저장·출력하지 않습니다(Argon2id 해시만 저장).
- 최고관리자는 1명으로 고정입니다(K7). 이미 있으면 새로 만들거나 비밀번호를 덮어쓰지 않고 안내만 출력한 뒤 0으로 끝납니다. 다른 아이디로 다시 실행해도 두 번째 최고관리자는 생기지 않습니다.
- 최고관리자는 관리자 로그인(`POST /api/v1/admin/auth/login`)을 씁니다. 사용자 로그인(`/api/v1/auth/login`)으로 들어오면 비밀번호가 맞아도 401 `INVALID_CREDENTIALS`입니다.

### 샘플 CSV 적재

원본 CSV 5개를 로컬 MariaDB 테이블에 적재합니다(S6, 최초 1회). 마이그레이션(`uv run alembic upgrade head`) 뒤 `backend/`에서 **이 순서대로** 실행합니다. master를 먼저 적재해야 이력 파일을 적재할 수 있고, 갱신 파일은 원본과 같은 `--kind`로 적재합니다. 입력 파일은 수정하지 않습니다.

```bash
cd backend
uv run python -m app.cli load-raw --kind master       "../재활용_수거_우선순위/샘플 CSV/master.csv"
uv run python -m app.cli load-raw --kind measurements "../재활용_수거_우선순위/샘플 CSV/measurements.csv"
uv run python -m app.cli load-raw --kind collections  "../재활용_수거_우선순위/샘플 CSV/collections.csv"
uv run python -m app.cli load-raw --kind measurements "../재활용_수거_우선순위/샘플 CSV/measurements_update.csv"
uv run python -m app.cli load-raw --kind collections  "../재활용_수거_우선순위/샘플 CSV/collections_update.csv"
```

기대 결과(명령마다 건수 요약을 출력하고 종료 코드 0):

| 순서 | 파일 | 출력(전체·적재·중복·충돌·오류) | 테이블 행 수(누적) |
|---|---|---|---|
| 1 | `master.csv` | 120 · 120 · 0 · 0 · 0 | `raw_bins` 120(구역 15개, 유형 `종이팩` 80·`투명페트병` 40) |
| 2 | `measurements.csv` | 50,000 · 49,999 · **1** · 0 · 0 | `raw_bin_measurements` 49,999 |
| 3 | `collections.csv` | 5,000 · 5,000 · 0 · 0 · 0 | `raw_bin_collections` 5,000 |
| 4 | `measurements_update.csv` | 1 · 1 · 0 · 0 · 0(`ME-CHECK-NEW`) | `raw_bin_measurements` **50,000** |
| 5 | `collections_update.csv` | 1 · 1 · 0 · 0 · 0(`CO-CHECK-NEW`) | `raw_bin_collections` **5,001** |

- 중복 1건은 `measurements.csv` 45001행 `ME-CHECK-001`(44997행과 같은 ID·같은 값)이며 `raw_load_issues`에 `DUPLICATE`로 남고 한 번만 적재됩니다. 개발 PC에서 `measurements.csv` 적재는 약 1.4초였습니다(2026-12-03 측정, 목표 1분 이내).
- 확인 SQL 예:

  ```sql
  SELECT COUNT(*), COUNT(DISTINCT zone_id) FROM raw_bins;                -- 120, 15
  SELECT bin_type, COUNT(*) FROM raw_bins GROUP BY bin_type;             -- 종이팩 80, 투명페트병 40
  SELECT COUNT(*) FROM raw_bin_measurements;                             -- 50000
  SELECT COUNT(*) FROM raw_bin_collections;                              -- 5001
  SELECT issue_type, source_row, raw_value FROM raw_load_issues;         -- DUPLICATE, 45001, ME-CHECK-001
  SELECT file_name, total_rows, inserted_rows, duplicate_rows FROM raw_load_files ORDER BY loaded_at, id;
  ```

**적재 규칙**(명세 2절·7.3절·7.5절)

- CSV는 UTF-8(BOM 허용), 쉼표 구분, 첫 행 헤더입니다. 헤더가 명세 2절 순서와 **정확히** 같지 않거나, UTF-8로 읽을 수 없거나, 이력 파일인데 master가 비어 있으면 그 파일은 아무것도 적재하지 않고 종료 코드 1로 끝납니다.
- 값은 모두 문자열로 읽어 ID 앞자리 0을 지키고(`B007`, `0012`), 앞뒤 공백만 지웁니다. ID·코드·분류 열은 대소문자까지 그대로 비교합니다(이진 콜레이션).
- 행마다 하나로 판정해 문제 행은 적재하지 않고 `raw_load_issues`(입력 행 번호·종류·열 이름·사유·원래 값)에 남깁니다. 원래 값이 2,000자를 넘으면 앞부분만 남기고 `…(잘림)`을 붙입니다(긴 값 하나 때문에 파일 전체가 실패하지 않음).
  - `INVALID`: 열 개수가 헤더와 다름, 필수값 공백, 길이 초과(ID 50자·이름 100자), `YYYY-MM-DD HH:mm:ss`가 아닌 시각(없는 날짜 포함), 숫자가 아니거나 0~100 밖이거나 소수 셋째 자리 이하가 있는 `fill_pct`·`threshold_pct`
  - `UNKNOWN_BIN`: 이력의 `bin_id`가 master에 없음
  - `DUPLICATE`: 같은 ID·같은 값이 이미 있거나 같은 파일에 다시 나옴(한 번만 씀, 수치는 값으로 비교해 `80`과 `80.00`은 같음)
  - `CONFLICT`: 같은 ID·다른 값(기존 행 유지)
- 원본 행마다 입력 파일 기록 ID(`load_file_id`)·입력 행 번호(`source_row`, 헤더가 1행)·적재 시각(`loaded_at`)이 있습니다. 적재 파일 기록(`raw_load_files`)에는 종류·원래 파일명·내용 SHA-256·전체 행 수·적재·중복·충돌·오류 건수·적재 시각·상태(`COMPLETED`·`COMPLETED_WITH_ISSUES`)를 남깁니다. 빈 줄은 행으로 세지 않습니다.
- 한 파일의 적재는 한 트랜잭션입니다. **같은 종류·같은 내용(SHA-256)의 파일을 다시 적재하면** 아무것도 바꾸지 않고 "같은 내용의 파일을 이미 적재했습니다"를 출력한 뒤 0으로 끝나므로 원본 행 수가 바뀌지 않습니다. 내용이 다른 파일의 겹치는 행은 위 `DUPLICATE`·`CONFLICT` 규칙을 따릅니다.
- 원본을 다시 적재하려면 원본 테이블을 비워야 합니다(이 스토리 범위에 삭제 기능은 없음). 웹앱의 대시보드는 원본이 아니라 반영한 SYNCBOX 결과(Excel)를 조회합니다.
