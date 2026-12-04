# 프로젝트 컨텍스트 (PROJECT)

<!-- 메인 세션과 하위 에이전트(developer · reviewer · fixer)가 작업 전에 함께 읽습니다.
     팀원 간 머지 충돌을 막기 위해 하위 에이전트는 이 파일을 직접 수정하지 않습니다.
     스택·명령·규약이 바뀌면 담당자가 PR에서 함께 갱신해 주세요. -->

## 개요
- 이름: 재활용 수거함 수거 우선순위 웹앱
- 목적: SYNCBOX에서 집계한 결과(`bin_latest`·`bin_hourly`)를 관리자가 업로드·반영하면, 초과 수거함과 구역·시간대별 적재율을 보여 주고 점검 요청을 처리한다. 교육 과제 MVP를 1인이 72시간 안에 만든다.
- 기준 문서: `재활용_수거_우선순위/개발_요구사항.md`(명세). 괄호 속 번호(A1, D9 등)는 이 명세와 [착수 전 확인 결과 문서](https://claude.ai/artifact/FzL8KfxCDKpf3vBbPYpsuN)의 결정 번호다. 이 파일과 명세가 다르면 명세를 따른다.

## 기술 스택
- 언어 / 런타임: Python 3.12(백엔드, 로컬 기본 Python은 3.14이므로 uv로 3.12 고정), TypeScript(프런트엔드, Node 24)
- 백엔드: FastAPI, Pydantic v2, pydantic-settings, SQLAlchemy 2.x(동기) + PyMySQL, Alembic, APScheduler, python-multipart, openpyxl, JWT, Argon2id. 실행은 gunicorn + uvicorn-worker(Windows는 uvicorn)
- 프런트엔드: React + TypeScript + Redux Toolkit, Vite 개발 서버, dayjs(KST 계산이 필요할 때만). 차트 라이브러리는 자유(U6)
- DB: 로컬 MariaDB 10 이상, `utf8mb4` + 대소문자 무시 콜레이션. 테스트는 같은 MariaDB의 테스트 스키마(E10)
  - 이 PC: Homebrew `mariadb@12.3`(12.3 LTS), `127.0.0.1:3306`. 클라이언트는 `/opt/homebrew/opt/mariadb@12.3/bin/mariadb`(PATH에 없음), 설정은 `/opt/homebrew/etc/my.cnf.d/local-port.cnf`
  - 다른 프로젝트의 Docker 컨테이너 `backend-mariadb-1`도 3306을 쓰므로 둘을 동시에 띄우지 않는다. DB 연결이 엉뚱한 서버로 가면 `docker ps`부터 확인한다.
- 패키지 매니저: uv(백엔드), npm(프런트엔드)

## 디렉터리 구조
- `backend/`: FastAPI 앱(uv 프로젝트). `app/` 아래 기능별 폴더를 두고, 그 안에서 라우터·서비스·저장소 계층을 나눈다(B9). 전체 구조는 `readMe.Md`의 '백엔드 구조'에 있다.
  - 공통: `core`(설정·DB·오류 코드표·KST·목록·로그·스케줄러), `api.py`(라우터 모음), `cli.py`(시드·최초 최고관리자·원본 적재 명령)
  - 계정·권한: `auth`, `members`, `me`, `permissions`, `admin_members`, `zones`(담당 구역)
  - 데이터: `raw_data`(원본 CSV 적재·별도 데이터 관리), `results`(전처리 결과 업로드·검증·반영·현재 결과)
  - 조회·처리: `dashboard`, `bins`(수거함 목록·상세), `inspections`(점검 요청 등록·관리자 조치 요청 처리)
  - `alembic/`(마이그레이션), `scripts/`(`init_env.py` `.env` 생성, `setup_local_db.py` DB·앱 계정 준비)
- `backend/tests/`: pytest + FastAPI `TestClient`(`conftest.py`의 `client`·`db_session` 픽스처, 기능별 `*_support.py` 도우미)
- `.github/workflows/backend.yml`: 백엔드 CI(MariaDB 서비스 컨테이너 + `uv sync`·ruff·pytest)
- `frontend/`: Vite + React + TS 앱. EDU 로고는 `frontend/src/assets/`에 복사해 쓴다.
- `tools/csv_to_xlsx.py`: SYNCBOX 결과 CSV를 웹앱 업로드용 XLSX(`result` 시트, 값만, ID 문자열)로 바꾸고 원본과 셀 단위로 대조한다. 사용법은 파일 머리 주석에 있다.
- `readMe.Md`: 두 서버 설치·실행, 주소, MariaDB 설정, 최초 관리자 생성, 샘플 CSV 적재 방법(제출물, 파일명 대소문자 그대로)
- `재활용_수거_우선순위/`: 명세, 질문지, `샘플 CSV/`(원본 입력), `SYNCBOX_결과/`(SYNCBOX에서 내보낸 결과 CSV·XLSX, 업로드 테스트 입력), `EDU_로고.png`
- `.claude/`, `CLAUDE.md`: Claude 오케스트레이션 설정 (제품 코드 아님)

## 검증 명령
<!-- developer·fixer·reviewer가 이 명령을 그대로 실행합니다. CI와 동일하게 맞추세요.
     워치 모드가 기본인 도구는 비대화형 명령(예: `pnpm vitest run`, `npx jest --ci`, `pytest -q`)으로 적고,
     커스텀 스크립트는 `npm run *` 같은 와일드카드 대신 스크립트 이름을 정확히 명시해
     `.claude/settings.json`의 permissions.allow에도 추가하세요 (예: `Bash(pnpm run test:unit)`). -->
| 목적 | 명령 | 비고 |
|---|---|---|
| 의존성 설치 | `cd backend && uv sync` / `cd frontend && npm ci` | allow 목록에 없어 실행 시 확인을 받는다 |
| 테스트 | `cd backend && uv run pytest -q` | 필수. 로컬 MariaDB 테스트 스키마 필요. 커버리지 확인은 `uv run pytest -q --cov`(목표 70%, C3) |
| 마이그레이션 검사 | `cd backend && uv run alembic check` | 모델과 마이그레이션이 같은지 확인. DB 스키마를 건드리면 필수. allow 목록에 없어 실행 시 확인을 받는다 |
| 린트 | `cd backend && uv run ruff check .` / `cd backend && uv run ruff format --check .` / `cd frontend && npm run lint` | |
| 타입 검사 | `cd frontend && npx tsc -b` | 백엔드 타입 검사는 명세 범위 밖 |
| 빌드 | `cd frontend && npm run build` | |

- 위 명령이 GitHub Actions 최소 CI의 범위다(pytest·ruff·tsc·빌드, D9). 백엔드 CI는 `.github/workflows/backend.yml`에 있고, 프런트 CI는 프런트 코드와 함께 추가한다.
- 로컬 준비·초기 데이터(`backend/`에서 순서대로, 자세한 옵션은 `readMe.Md`):
  `uv run python scripts/init_env.py` -> `uv run python scripts/setup_local_db.py` -> `uv run alembic upgrade head` -> `uv run python -m app.cli seed` -> `uv run python -m app.cli create-superadmin` -> `uv run python -m app.cli load-raw --kind master|measurements|collections <csv>`
- 프런트 E2E(Playwright, F7)는 선택이며, 일정이 넘치면 제출 뒤로 미룬다.

## 코딩 규약 & 주의사항
- **범위**: 추가 기능은 오류 행 CSV 다운로드만 구현한다(P5). 조회 조건 저장, FAQ 챗봇, 회원 탈퇴(A20), 화면에서 새 메뉴 추가(K9)는 만들지 않는다.
- **날짜·시간**: 저장·입력·표시 모두 KST다. API 입출력은 `YYYY-MM-DD HH:mm:ss` 문자열만 허용하고, `T` 구분자·타임존 접미사·소수 초·날짜만 있는 값은 400 `INVALID_DATETIME`과 `field`로 거부한다. DB는 초 단위 `DATETIME`을 쓰고, 연결마다 `SET time_zone = '+09:00'`을 실행한다. 범위 조건은 항상 `시작 <= 값 < 종료`이다.
- **ID와 파일 값**: CSV·XLSX의 ID는 문자열로 읽어 앞자리 0을 지킨다. pandas를 쓰면 `dtype=str, keep_default_na=False`로 읽는다. 미확인 수거함(`fill_pct`·`is_over_threshold` 빈칸)은 0이나 정상으로 바꾸지 않는다.
- **API**: 경로는 `/api/v1/…` 아래 화면 단위로 짓는다. 목록 응답은 `{items, total, page, size}`로 감싸고, 단건은 그대로 돌려준다. 조회 조건은 URL이 아니라 POST 본문으로 받는다(F3). 상태를 바꾸는 API를 `GET`으로 만들지 않는다.
- **오류 응답**: 오류는 `code`·`message`를 주고, 고칠 수 있는 오류에는 `field` 또는 `row`를 붙인다. 입력 검증 실패는 422가 아니라 400이다. 서버 내부 오류는 일반 안내와 추적 ID만 주고, 비밀번호·토큰·SQL·스택은 응답과 로그 화면에 넣지 않는다.
- **상태 코드**: 401은 미인증·만료, 403은 권한·위임 범위 밖, 404는 삭제된 대상이다. 409는 아이디·이메일 중복, 점검 요청 `version` 불일치·허용되지 않는 상태 전환(본문에 현재 상태 `current`)·처리 중 요청 중복, 마지막 최고관리자 변경, DB 잠금 충돌(`CONCURRENT_UPDATE`, 다시 보내면 됨)에 쓴다. 오류 코드는 `backend/app/core/errors.py`의 `ERROR_CATALOG`에 먼저 추가한다.
- **인증**: JWT 액세스 토큰(8시간)과 리프레시 토큰(회전, 로그인부터 최대 24시간)을 HttpOnly·`SameSite=Lax` 쿠키에만 담는다(`Secure` 끔). 본문·localStorage에 토큰을 두지 않는다. CSRF 토큰은 쓰지 않는다(A14).
- **CORS**: `http://localhost:5173`만 허용하고 `allow_credentials=True`로 둔다. 프런트는 `credentials: "include"`를 쓴다. 상태를 바꾸는 요청은 `Origin`이 허용 출처가 아니면 403 `ORIGIN_NOT_ALLOWED`이므로, Swagger UI(`http://localhost:8000/docs`)에서 POST를 시험하려면 `CORS_ALLOW_ORIGINS`에 `http://localhost:8000`을 더한다.
- **권한**: 매 요청 DB에서 활성 상태와 권한을 읽고 캐시하지 않는다(K10). 공통 의존성 `Depends(require_permission(<메뉴>, <기능>))`으로 검사하고, 사용자 조회 API에는 담당 구역 조건을 붙인다(K6). 메뉴는 `app/permissions/catalog.py`의 하위 메뉴 키(`MenuKey`, 상위 그룹 키가 아님)와 `Action`으로 지정한다. 관리자 API는 `app/api.py`의 `admin_protected_router`(관리자 3역할만 통과, `user`는 403)에 붙이고, 사용자 API는 `api_router`에 붙인다.
- **DB**: 모든 테이블의 PK는 UUID v7이다(E1). 삭제는 `deleted_at`·비활성 표시만 하는 소프트 삭제다. 스키마 변경은 Alembic으로만 하고, 초기 데이터는 시드 명령으로 넣는다. 회원·권한·요청·업로드는 이력 테이블을 둔다.
- **개인정보**: 비밀번호는 Argon2id 해시로 저장한다. 이메일·휴대전화는 암호화하고, 이메일 중복은 HMAC 해시 열의 고유 제약으로 막는다. 로그에서 이메일·휴대전화·IP를 가린다.
- **업로드 반영**: `.xlsx`(`result` 시트)와 `.csv`를 받고, 파일 내용은 DB에 저장한다. 기준 기간은 파일에서 읽는다. `bin_latest`·`bin_hourly`는 같은 기간일 때만 한 트랜잭션으로 함께 반영한다. 같은 내용이면 집계 행을 재사용하고, 실패하면 직전 활성 결과를 유지한다. 오류 행 CSV에는 UTF-8 BOM을 넣는다. 파일은 LONGBLOB으로 저장하고 드라이버가 16진 문자열로 보내므로 MariaDB `max_allowed_packet`의 약 절반(기본 16MiB면 약 8MiB)까지만 올릴 수 있다(넘으면 400 `FILE_TOO_LARGE`).
- **설정·비밀값**: `.env`는 커밋하지 않고 `.env.example`에는 변수명과 자리표시자만 둔다. JWT 서명 키·암호화 키·DB 계정은 환경 변수로 받는다.
- **프런트**: API 타입은 `openapi.json`에서 생성한다(F4). 서버가 준 `field` 오류는 해당 입력란에 붙인다. 색은 배경 `#F0FDF4`, 본문 `#14532D`, 경고 `#B45309`이고, 상태는 색과 텍스트를 함께 표시한다. EDU 로고 대체 텍스트는 `EDU`다.
- **건드리지 않을 것**: `재활용_수거_우선순위/샘플 CSV/`와 `SYNCBOX_결과/`는 입력 자료이므로 수정하지 않는다. 명세는 사용자가 요청할 때만 고친다.

## 팀 교훈 (반복 주의사항)
<!-- 반복해서 발생하는 실수나 프로젝트 특유의 함정을 짧게 추가합니다. -->
- 측정 표본은 2026-09-01 00:00:00 ~ 2026-11-30 08:03:00(KST)이다. 비교 예시 기간 11/28·11/29 00:00~12:00에는 관측이 있지만, 11/30은 08:03 이후 관측이 없다.
- 샘플 수거함 120개는 `종이팩` 80개·`투명페트병` 40개다. 유형 필터와 아이콘은 실제 두 유형으로 확인하고 가상 유형은 추가하지 않는다.
- 개발 스키마 `recycle`, 테스트 스키마 `recycle_test`, 앱 계정 `recycle_app`은 `scripts/setup_local_db.py`로 만든다. 비밀번호는 `backend/.env`에만 둔다(`scripts/init_env.py`가 무작위로 채움). 테스트는 DB명이 `_test`로 끝나지 않으면 시작하지 않는다.
- 로컬 MariaDB 12.3은 `innodb_snapshot_isolation=ON`이다. 트랜잭션 스냅숏 뒤에 다른 트랜잭션이 바꾼 행을 잠그거나 고치면 1020 오류가 난다. 잠그고 쓰는 작업은 검사용 조회 트랜잭션을 끝내고(`rollback`) 새 트랜잭션의 첫 문장으로 잠금 읽기(`SELECT … FOR UPDATE`)를 한 뒤 쓰고, 전체를 `retry_on_conflict`(`app/core/db.py`)로 감싼다. 아직 없는 행을 `FOR UPDATE`로 잠그면 간격 잠금만 잡혀 두 요청이 함께 통과하고 INSERT에서 한쪽이 교착(1213)으로 롤백되는데, 이것도 `retry_on_conflict`가 다시 시도해 먼저 커밋한 결과를 보게 한다(예: `app/results/apply.py`의 현재 결과 행).
- 앱·테스트 세션은 `autoflush=False`다. 커밋 전에 같은 트랜잭션에서 방금 바꾼 행을 다시 조회하려면 먼저 `db.flush()`를 한다.
