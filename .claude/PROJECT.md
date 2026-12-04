# 프로젝트 컨텍스트 (PROJECT)

<!-- 메인 세션과 하위 에이전트(developer · reviewer · fixer)가 작업 전에 읽는 색인입니다. 모든 작업에 필요한 것만 여기 두고, 영역별 내용은 `.claude/project/`에 둡니다.
     하위 에이전트는 이 파일과 `.claude/project/`를 직접 수정하지 않습니다. 스택·명령·규약이 바뀌면 담당자가 PR에서 해당 문서를 함께 갱신해 주세요. -->

## 개요
- 이름: 재활용 수거함 수거 우선순위 웹앱
- 목적: SYNCBOX에서 집계한 결과(`bin_latest`·`bin_hourly`)를 관리자가 업로드·반영하면, 초과 수거함과 구역·시간대별 적재율을 보여 주고 점검 요청을 처리한다. 교육 과제 MVP를 1인이 72시간 안에 만든다.
- 기준 문서: `재활용_수거_우선순위/개발_요구사항.md`(명세). 괄호 속 번호(A1, D9 등)는 이 명세와 [착수 전 확인 결과 문서](https://claude.ai/artifact/FzL8KfxCDKpf3vBbPYpsuN)의 결정 번호다. 이 파일·영역 문서와 명세가 다르면 명세를 따른다.
- 스택: 백엔드 Python 3.12 · FastAPI · SQLAlchemy 2.x · MariaDB(uv), 프런트엔드 React · TypeScript · Redux Toolkit · Vite(npm)

## 문서 지도 (해당하는 문서만 읽는다)
기술 스택·디렉터리 구조·코딩 규약·팀 교훈의 상세는 `.claude/project/` 아래 문서에 있다. **코드를 고치거나 검수하기 전에, 이번 작업에 해당하는 문서를 모두 읽는다.** 해당하지 않는 문서는 읽지 않고, 작업 중에 다른 영역에 닿으면 그때 읽는다.

| `.claude/project/` 문서 | 읽을 때 |
|---|---|
| `backend.md` | `backend/` 코드·테스트·마이그레이션(스택, 폴더 구조, 권한·DB·개인정보·비밀값, 트랜잭션·세션 교훈) |
| `frontend.md` | `frontend/` 코드·테스트(스택, 타입 생성·오류 표시·색·로고, E2E) |
| `api-contract.md` | 백엔드 API를 만들거나 고칠 때, 프런트에서 API 호출·오류·날짜·로그인을 다룰 때(날짜 형식, 목록·오류 응답, 상태 코드, 인증 쿠키, CORS) |
| `data.md` | 결과 업로드·반영, 원본 CSV 적재, CSV·XLSX 읽기·쓰기, `tools/`·`재활용_수거_우선순위/` |
| `local-env.md` | 로컬 DB·`.env`·초기 데이터 준비, DB 연결·테스트 스키마 문제, CI |

- `readMe.Md`(설치·실행, MariaDB 설정, 최초 관리자 생성, 샘플 CSV 적재, 기능별 API 설명. 제출물, 파일명 대소문자 그대로)는 약 86KB다. 통째로 읽지 말고 `grep -n '^#' readMe.Md`로 절을 찾아 필요한 절만 읽는다.
- **이 브랜치 상태**: `feature/backend`를 합치기 전이라 `backend/`·`readMe.Md`·`.github/`가 없다. 백엔드 명령(`cd backend …`)은 실행 대상이 없고, `readMe.Md`는 `git show feature/backend:readMe.Md`로 필요한 절만 읽는다. 합친 뒤 이 줄을 지운다.
- `.claude/`, `CLAUDE.md`: Claude 오케스트레이션 설정 (제품 코드 아님)

## 공통 규칙 (모든 작업)
- **범위**: 추가 기능은 오류 행 CSV 다운로드만 구현한다(P5). 조회 조건 저장, FAQ 챗봇, 회원 탈퇴(A20), 화면에서 새 메뉴 추가(K9)는 만들지 않는다.
- **건드리지 않을 것**: `재활용_수거_우선순위/샘플 CSV/`와 `SYNCBOX_결과/`는 입력 자료이므로 수정하지 않는다. 명세는 사용자가 요청할 때만 고친다.
- **미확인 수거함**: 미확인 수거함(`fill_pct`·`is_over_threshold` 빈칸)은 0이나 정상으로 바꾸지 않는다.
- **샘플 기간**: 측정 표본은 2026-09-01 00:00:00 ~ 2026-11-30 08:03:00(KST)이다. 비교 예시 기간 11/28·11/29 00:00~12:00에는 관측이 있지만, 11/30은 08:03 이후 관측이 없다.
- **샘플 유형**: 샘플 수거함 120개는 `종이팩` 80개·`투명페트병` 40개다. 유형 필터와 아이콘은 실제 두 유형으로 확인하고 가상 유형은 추가하지 않는다.

## 검증 명령
<!-- developer·fixer·reviewer가 이 명령을 그대로 실행합니다. CI와 동일하게 맞추고, 비대화형 명령(예: `pytest -q`, `npx vitest run`)으로 적으세요.
     커스텀 스크립트는 `npm run *` 같은 와일드카드 대신 이름을 정확히 적고 `.claude/settings.json`의 permissions.allow에도 추가하세요. -->
| 목적 | 명령 | 비고 |
|---|---|---|
| 의존성 설치 | `cd backend && uv sync` / `cd frontend && npm ci` | allow 목록에 없어 실행 시 확인을 받는다 |
| 테스트 | `cd backend && uv run pytest -q` | 필수. 로컬 MariaDB 테스트 스키마 필요. 커버리지 확인은 `uv run pytest -q --cov`(목표 70%, C3) |
| 마이그레이션 검사 | `cd backend && uv run alembic check` | 모델과 마이그레이션이 같은지 확인. DB 스키마를 건드리면 필수. allow 목록에 없어 실행 시 확인을 받는다 |
| 린트 | `cd backend && uv run ruff check .` / `cd backend && uv run ruff format --check .` / `cd frontend && npm run lint` | |
| 타입 검사 | `cd frontend && npx tsc -b` | 백엔드 타입 검사는 명세 범위 밖 |
| 빌드 | `cd frontend && npm run build` | |

- 위 명령이 GitHub Actions 최소 CI의 범위다(pytest·ruff·tsc·빌드, D9). 백엔드 CI는 `.github/workflows/backend.yml`에 있고, 프런트 CI는 프런트 코드와 함께 추가한다.
