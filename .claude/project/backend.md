# 백엔드 (`backend/`)

<!-- 색인은 `.claude/PROJECT.md`. 하위 에이전트는 이 파일을 직접 수정하지 않습니다. -->

## 기술 스택
- 언어 / 런타임: Python 3.12(로컬 기본 Python은 3.14이므로 uv로 3.12 고정)
- 라이브러리: FastAPI, Pydantic v2, pydantic-settings, SQLAlchemy 2.x(동기) + PyMySQL, Alembic, APScheduler, python-multipart, openpyxl, JWT, Argon2id. 실행은 gunicorn + uvicorn-worker(Windows는 uvicorn)
- DB: 로컬 MariaDB 10 이상, `utf8mb4` + 대소문자 무시 콜레이션. 테스트는 같은 MariaDB의 테스트 스키마(E10). 이 PC의 설치·연결·준비 절차는 `local-env.md`에 있다.
- 패키지 매니저: uv

## 디렉터리 구조
- `backend/`: FastAPI 앱(uv 프로젝트). `app/` 아래 기능별 폴더를 두고, 그 안에서 라우터·서비스·저장소 계층을 나눈다(B9). 전체 구조는 `readMe.Md`의 '백엔드 구조'에 있다.
  - 공통: `core`(설정·DB·오류 코드표·KST·목록·로그·스케줄러), `api.py`(라우터 모음), `cli.py`(시드·최초 최고관리자·원본 적재 명령)
  - 계정·권한: `auth`, `members`, `me`, `permissions`, `admin_members`, `zones`(담당 구역)
  - 데이터: `raw_data`(원본 CSV 적재·별도 데이터 관리), `results`(전처리 결과 업로드·검증·반영·현재 결과)
  - 조회·처리: `dashboard`, `bins`(수거함 목록·상세), `inspections`(점검 요청 등록·관리자 조치 요청 처리)
  - `alembic/`(마이그레이션), `scripts/`(`init_env.py` `.env` 생성, `setup_local_db.py` DB·앱 계정 준비)
- `backend/tests/`: pytest + FastAPI `TestClient`(`conftest.py`의 `client`·`db_session` 픽스처, 기능별 `*_support.py` 도우미)

## 코딩 규약 & 주의사항
- **API·오류·상태 코드·인증·CORS**: `api-contract.md`에 있다.
- **권한**: 매 요청 DB에서 활성 상태와 권한을 읽고 캐시하지 않는다(K10). 공통 의존성 `Depends(require_permission(<메뉴>, <기능>))`으로 검사하고, 사용자 조회 API에는 담당 구역 조건을 붙인다(K6). 메뉴는 `app/permissions/catalog.py`의 하위 메뉴 키(`MenuKey`, 상위 그룹 키가 아님)와 `Action`으로 지정한다. 관리자 API는 `app/api.py`의 `admin_protected_router`(관리자 3역할만 통과, `user`는 403)에 붙이고, 사용자 API는 `api_router`에 붙인다.
- **DB**: 모든 테이블의 PK는 UUID v7이다(E1). 삭제는 `deleted_at`·비활성 표시만 하는 소프트 삭제다. 스키마 변경은 Alembic으로만 하고, 초기 데이터는 시드 명령으로 넣는다. 회원·권한·요청·업로드는 이력 테이블을 둔다. 날짜·시간은 초 단위 `DATETIME`을 쓰고, 연결마다 `SET time_zone = '+09:00'`을 실행한다.
- **개인정보**: 비밀번호는 Argon2id 해시로 저장한다. 이메일·휴대전화는 암호화하고, 이메일 중복은 HMAC 해시 열의 고유 제약으로 막는다. 로그에서 이메일·휴대전화·IP를 가린다.
- **설정·비밀값**: `.env`는 커밋하지 않고 `.env.example`에는 변수명과 자리표시자만 둔다. JWT 서명 키·암호화 키·DB 계정은 환경 변수로 받는다.
- **파일 업로드·반영, CSV·XLSX 읽기**: `data.md`에 있다.

## 팀 교훈 (반복 주의사항)
<!-- 백엔드에서 반복해서 발생하는 실수나 함정을 짧게 추가합니다. -->
- 로컬 MariaDB 12.3은 `innodb_snapshot_isolation=ON`이다. 트랜잭션 스냅숏 뒤에 다른 트랜잭션이 바꾼 행을 잠그거나 고치면 1020 오류가 난다. 잠그고 쓰는 작업은 검사용 조회 트랜잭션을 끝내고(`rollback`) 새 트랜잭션의 첫 문장으로 잠금 읽기(`SELECT … FOR UPDATE`)를 한 뒤 쓰고, 전체를 `retry_on_conflict`(`app/core/db.py`)로 감싼다. 아직 없는 행을 `FOR UPDATE`로 잠그면 간격 잠금만 잡혀 두 요청이 함께 통과하고 INSERT에서 한쪽이 교착(1213)으로 롤백되는데, 이것도 `retry_on_conflict`가 다시 시도해 먼저 커밋한 결과를 보게 한다(예: `app/results/apply.py`의 현재 결과 행).
- 앱·테스트 세션은 `autoflush=False`다. 커밋 전에 같은 트랜잭션에서 방금 바꾼 행을 다시 조회하려면 먼저 `db.flush()`를 한다.
