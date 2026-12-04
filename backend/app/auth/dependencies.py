"""인증 의존성(공개 API).

- `get_auth_context`: `access_token` 쿠키를 검사해 현재 회원·토큰 묶음·액세스 토큰 만료 시각을
  돌려준다. 임시 비밀번호 변경이 필요한 회원은 허용 목록
  (`app.auth.constants.PASSWORD_CHANGE_ALLOWED_APIS`)에 있는 API에서만 통과하고, 그 밖의 보호
  API에서는 403 `PASSWORD_CHANGE_REQUIRED`를 받는다. 허용 목록은 그 상수 한곳에서만 고친다.
- `get_current_member`: 위 검사를 거친 현재 회원(역할 `member.role`을 함께 읽은 상태). 일반 보호
  API와 이후 `require_permission`은 이 의존성 위에 올린다.

예:
    @router.get("/something")
    def read_something(member: CurrentMember) -> ...: ...
"""

from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import APIKeyCookie

from app.auth import service
from app.auth.constants import PASSWORD_CHANGE_ALLOWED_APIS
from app.auth.cookies import ACCESS_COOKIE
from app.auth.service import AuthContext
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


def allowed_during_password_change(request: Request) -> bool:
    """임시 비밀번호 변경이 필요한 회원이 이 요청을 쓸 수 있는지(허용 목록과 정확히 같을 때만).

    라우터 경로 틀이 아니라 실제 요청 경로를 비교하므로 목록과 조금이라도 다르면(끝 `/` 등)
    허용하지 않는다(안전한 쪽으로 실패).
    """
    return (request.method, request.scope["path"]) in PASSWORD_CHANGE_ALLOWED_APIS


def get_auth_context(
    request: Request,
    db: DbSession,
    clock: ClockDep,
    access_token: Annotated[str | None, Depends(access_token_cookie)],
) -> AuthContext:
    if not access_token:
        raise UnauthorizedError()
    context = service.authenticate(db, access_token, now=clock())
    if context.member.must_change_password and not allowed_during_password_change(request):
        raise ForbiddenError(code=ErrorCode.PASSWORD_CHANGE_REQUIRED)
    return context


AuthContextDep = Annotated[AuthContext, Depends(get_auth_context)]


def get_current_member(context: AuthContextDep) -> Member:
    return context.member


CurrentMember = Annotated[Member, Depends(get_current_member)]
