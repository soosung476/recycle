# 로컬 환경·DB 준비·CI

<!-- 색인은 `.claude/PROJECT.md`. 하위 에이전트는 이 파일을 직접 수정하지 않습니다. -->

## 이 PC의 MariaDB
- Homebrew `mariadb@12.3`(12.3 LTS), `127.0.0.1:3306`. 클라이언트는 `/opt/homebrew/opt/mariadb@12.3/bin/mariadb`(PATH에 없음), 설정은 `/opt/homebrew/etc/my.cnf.d/local-port.cnf`
- 다른 프로젝트의 Docker 컨테이너 `backend-mariadb-1`도 3306을 쓰므로 둘을 동시에 띄우지 않는다. DB 연결이 엉뚱한 서버로 가면 `docker ps`부터 확인한다.

## 스키마·계정
- 개발 스키마 `recycle`, 테스트 스키마 `recycle_test`, 앱 계정 `recycle_app`은 `scripts/setup_local_db.py`로 만든다. 비밀번호는 `backend/.env`에만 둔다(`scripts/init_env.py`가 무작위로 채움). 테스트는 DB명이 `_test`로 끝나지 않으면 시작하지 않는다.

## 로컬 준비·초기 데이터
- `backend/`에서 순서대로(자세한 옵션은 `readMe.Md`의 '백엔드 (FastAPI)'와 '최초 관리자 생성과 샘플 CSV 적재' 절):
  `uv run python scripts/init_env.py` -> `uv run python scripts/setup_local_db.py` -> `uv run alembic upgrade head` -> `uv run python -m app.cli seed` -> `uv run python -m app.cli create-superadmin` -> `uv run python -m app.cli load-raw --kind master|measurements|collections <csv>`

## CI
- `.github/workflows/backend.yml`: 백엔드 CI(MariaDB 서비스 컨테이너 + `uv sync`·ruff·pytest)
- CI 범위는 `.claude/PROJECT.md`의 '검증 명령' 표와 같다.
