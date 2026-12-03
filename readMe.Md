# 재활용 수거함 수거 우선순위 웹앱

SYNCBOX에서 집계한 결과(`bin_latest`·`bin_hourly`)를 관리자가 업로드·반영하면, 초과 수거함과 구역·시간대별 적재율을 보여 주고 점검 요청을 처리하는 웹앱입니다.

| 서버 | 폴더 | 주소 |
|---|---|---|
| 백엔드 (FastAPI) | `backend/` | http://localhost:8000 (API 기본 주소, 경로는 `/api/v1/…`) |
| 프런트엔드 (React) | `frontend/` | http://localhost:5173 |

두 서버는 별도 터미널에서 따로 실행합니다. 날짜·시간은 모두 한국시간(KST)입니다.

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
| `UPLOAD_RATE_LIMIT_ENABLED` | 업로드 속도 제한(시연 중에는 `false`) | `true` |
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

스키마 변경은 Alembic으로만 합니다. 새 리비전: `uv run alembic revision --autogenerate --rev-id 0002 -m "설명"`(모델은 `app/models.py`에서 import해야 인식됩니다). 새 리비전 파일은 `ruff check --fix`와 `ruff format`을 자동으로 거칩니다(쓰지 않는 import 제거).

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

### CORS·쿠키 메모

- 허용 출처는 `CORS_ALLOW_ORIGINS`(기본 `http://localhost:5173`)뿐이며 `allow_credentials=True`입니다. 메서드(`GET, POST, PUT, PATCH, DELETE, OPTIONS`)와 헤더(`Accept, Accept-Language, Content-Language, Content-Type`)는 와일드카드 없이 명시합니다. 프런트가 읽을 수 있게 `X-Trace-Id`, `Content-Disposition`을 노출합니다.
- 프런트엔드는 쿠키를 보내는 API 요청에 `credentials: "include"`를 지정합니다.
- 인증 토큰은 HttpOnly·`SameSite=Lax` 쿠키에만 담고, 로컬 http이므로 `Secure`는 끕니다. 브라우저 주소와 API 주소는 모두 `localhost`로 맞춥니다(`127.0.0.1`과 섞으면 출처·쿠키가 달라집니다).

### API 공통 계약

- 오류 응답: `{"code": "...", "message": "..."}`, 고칠 수 있는 오류에는 `field` 또는 `row`가 붙습니다. 입력 검증 실패는 422가 아니라 **400**입니다. 서버 내부 오류는 `{"code": "INTERNAL_ERROR", "message": "...", "trace_id": "..."}`만 줍니다. 오류 코드표는 `backend/app/core/errors.py`의 `ERROR_CATALOG`입니다.
- 날짜·시간: 입력·응답 모두 `YYYY-MM-DD HH:mm:ss`(KST). 다른 형식은 400 `INVALID_DATETIME`. 범위는 `시작 <= 값 < 종료`이고 시작 >= 종료면 400 `INVALID_RANGE`.
- 목록: 조회 조건과 `page`(1~100000)·`size`(1~100)를 POST 본문으로 받고, `{items, total, page, size}`로 응답합니다.

### 백엔드 구조

```
backend/
├── main.py                # ASGI 진입점(app)
├── gunicorn.conf.py       # gunicorn 마스터 로그를 앱 로그 파일로 보냄
├── app/
│   ├── factory.py         # 앱 조립(로깅·CORS·추적 ID·오류 처리기·라우터·스케줄러)
│   ├── api.py             # /api/v1 라우터 모음
│   ├── models.py          # Alembic이 보는 모델 모음
│   ├── jobs.py            # 주기 작업 등록 지점
│   ├── core/              # 설정·DB·ORM 믹스인·오류·KST·목록·로그·스케줄러 공통 모듈
│   └── health/            # 기능 폴더 예: router·service·repository·schemas
├── alembic/               # 마이그레이션
├── scripts/               # init_env.py(.env 생성), setup_local_db.py(DB·계정 준비)
└── tests/                 # pytest + TestClient (conftest.py에 client·db_session 픽스처)
```

### CI

`.github/workflows/backend.yml`이 MariaDB 서비스 컨테이너를 띄우고 더미 비밀값 환경 변수로 `uv sync`, `ruff check`, `ruff format --check`, `pytest -q`를 `backend/`에서 실행합니다.

---

## 프런트엔드 (React)

이후 작성합니다.

---

## 최초 관리자 생성과 샘플 CSV 적재

이후 작성합니다.
