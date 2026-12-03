"""인증 의존성(공개 API).

- `get_auth_session`: `access_token` 쿠키를 검사해 현재 회원과 토큰 묶음을 돌려준다. 임시 비밀번호
  변경이 필요한 회원도 통과한다(`GET /auth/me`, 임시 비밀번호 변경 API 전용).
- `get_current_member`: 위에 더해 임시 비밀번호 변경이 필요한 회원을 403
  `PASSWORD_CHANGE_REQUIRED`로 막는다. 일반 보호 API와 이후 `require_permission`은 이 의존성
  위에 올린다. 돌려주는 회원은 역할(`member.role`)을 함께 읽은 상태다.

예:
    @router.get("/something")
    def read_something(member: CurrentMember) -> ...: ...
"""

from typing import Annotated

from fastapi import Depends
from fastapi.security import APIKeyCookie

from app.auth import service
from app.auth.cookies import ACCESS_COOKIE
from app.auth.service import AuthSession
from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import ErrorCode, ForbiddenError, UnauthorizedError
from app.members.models import Member

access_token_cookie = APIKeyCookie(
    name=ACCESS_COOKIE,
    auto_error=False,
    scheme_name="AccessTokenCookie",
    description="로그인 때 받은 HttpOnly `access_token` 쿠키(브라우저가 자동으로 보냄)",
)


def get_auth_session(
    db: DbSession,
    clock: ClockDep,
    access_token: Annotated[str | None, Depends(access_token_cookie)],
) -> AuthSession:
    if not access_token:
        raise UnauthorizedError()
    return service.authenticate(db, access_token, now=clock())


AuthSessionDep = Annotated[AuthSession, Depends(get_auth_session)]


def get_current_member(session: AuthSessionDep) -> Member:
    if session.member.must_change_password:
        raise ForbiddenError(code=ErrorCode.PASSWORD_CHANGE_REQUIRED)
    return session.member


CurrentMember = Annotated[Member, Depends(get_current_member)]
