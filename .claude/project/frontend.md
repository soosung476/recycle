# 프런트엔드 (`frontend/`)

<!-- 색인은 `.claude/PROJECT.md`. 하위 에이전트는 이 파일을 직접 수정하지 않습니다. -->

## 기술 스택
- 언어 / 런타임: TypeScript, Node 24
- 라이브러리: React + TypeScript + Redux Toolkit, Vite 개발 서버, dayjs(KST 계산이 필요할 때만). 차트 라이브러리는 자유(U6)
- 패키지 매니저: npm

## 디렉터리 구조
- `frontend/`: Vite + React + TS 앱. EDU 로고는 `frontend/src/assets/`에 복사해 쓴다(원본은 `재활용_수거_우선순위/EDU_로고.png`).

## 코딩 규약 & 주의사항
- **API 타입**: `openapi.json`에서 생성한다(F4).
- **API 호출**: `credentials: "include"`를 쓴다. 날짜·시간 형식, 목록 응답, 오류 응답, 상태 코드, 인증 쿠키는 `api-contract.md`에 있다.
- **오류 표시**: 서버가 준 `field` 오류는 해당 입력란에 붙인다.
- **색·상태**: 색은 배경 `#F0FDF4`, 본문 `#14532D`, 경고 `#B45309`이고, 상태는 색과 텍스트를 함께 표시한다.
- **로고**: EDU 로고 대체 텍스트는 `EDU`다.
- **파일 업로드 화면**: 받는 형식·크기 한도·오류 행 CSV는 `data.md`에 있다.

## 검증
- 프런트 E2E(Playwright, F7)는 선택이며, 일정이 넘치면 제출 뒤로 미룬다.

## 팀 교훈 (반복 주의사항)
<!-- 프런트에서 반복해서 발생하는 실수나 함정을 짧게 추가합니다. -->
