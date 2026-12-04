# API 계약 (백엔드가 구현하고 프런트가 따른다)

<!-- 색인은 `.claude/PROJECT.md`. 하위 에이전트는 이 파일을 직접 수정하지 않습니다. -->

기능별 요청·응답은 `readMe.Md`의 기능 절(예: '대시보드', '조치 요청 관리')과 'API 공통 계약' 절에 있다. `readMe.Md`는 크므로 해당 절만 읽는다.

- **날짜·시간**: 저장·입력·표시 모두 KST다. API 입출력은 `YYYY-MM-DD HH:mm:ss` 문자열만 허용하고, `T` 구분자·타임존 접미사·소수 초·날짜만 있는 값은 400 `INVALID_DATETIME`과 `field`로 거부한다. 범위 조건은 항상 `시작 <= 값 < 종료`이다. (DB 저장 방식은 `backend.md`의 DB 규약)
- **API**: 경로는 `/api/v1/…` 아래 화면 단위로 짓는다. 목록 응답은 `{items, total, page, size}`로 감싸고, 단건은 그대로 돌려준다. 조회 조건은 URL이 아니라 POST 본문으로 받는다(F3). 상태를 바꾸는 API를 `GET`으로 만들지 않는다.
- **오류 응답**: 오류는 `code`·`message`를 주고, 고칠 수 있는 오류에는 `field` 또는 `row`를 붙인다. 입력 검증 실패는 422가 아니라 400이다. 서버 내부 오류는 일반 안내와 추적 ID만 주고, 비밀번호·토큰·SQL·스택은 응답과 로그 화면에 넣지 않는다.
- **상태 코드**: 401은 미인증·만료, 403은 권한·위임 범위 밖, 404는 삭제된 대상이다. 409는 아이디·이메일 중복, 점검 요청 `version` 불일치·허용되지 않는 상태 전환(본문에 현재 상태 `current`)·처리 중 요청 중복, 마지막 최고관리자 변경, DB 잠금 충돌(`CONCURRENT_UPDATE`, 다시 보내면 됨)에 쓴다. 오류 코드는 `backend/app/core/errors.py`의 `ERROR_CATALOG`에 먼저 추가한다.
- **인증**: JWT 액세스 토큰(8시간)과 리프레시 토큰(회전, 로그인부터 최대 24시간)을 HttpOnly·`SameSite=Lax` 쿠키에만 담는다(`Secure` 끔). 본문·localStorage에 토큰을 두지 않는다. CSRF 토큰은 쓰지 않는다(A14).
- **CORS**: `http://localhost:5173`만 허용하고 `allow_credentials=True`로 둔다. 프런트는 `credentials: "include"`를 쓴다. 상태를 바꾸는 요청은 `Origin`이 허용 출처가 아니면 403 `ORIGIN_NOT_ALLOWED`이므로, Swagger UI(`http://localhost:8000/docs`)에서 POST를 시험하려면 `CORS_ALLOW_ORIGINS`에 `http://localhost:8000`을 더한다.
