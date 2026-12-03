"""인증 API(`/api/v1/auth/*`). 토큰은 쿠키로만 주고 JSON 본문에는 넣지 않는다.

상태를 바꾸는 API는 모두 POST다(GET으로 부르면 405).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status

from app.auth import service
from app.auth.constants import LoginPortal
from app.auth.cookies import REFRESH_COOKIE, clear_auth_cookies, set_auth_cookies
from app.auth.dependencies import AuthSessionDep, access_token_cookie
from app.auth.schemas import LoginRequest, SignupRequest, TemporaryPasswordChangeRequest
from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import UnauthorizedError, error_response, error_responses
from app.members.schemas import MemberSummary

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post(
    "/signup",
    status_code=status.HTTP_201_CREATED,
    response_model=MemberSummary,
    summary="회원 가입(USER 역할, 바로 사용 가능)",
    responses=error_responses(400, 403, 409),
)
def signup(body: SignupRequest, db: DbSession) -> MemberSummary:
    member = service.signup(db, body.to_new_member())
    return MemberSummary.of(member)


def _login(
    portal: LoginPortal,
    body: LoginRequest,
    request: Request,
    response: Response,
    db: DbSession,
    clock: ClockDep,
) -> MemberSummary:
    outcome = service.login(
        db,
        login_id=body.login_id,
        password=body.password,
        portal=portal,
        ip_address=request.client.host if request.client else None,
        now=clock(),
    )
    tokens = outcome.tokens
    set_auth_cookies(
        response,
        access_token=tokens.access_token,
        access_max_age=tokens.access_max_age,
        refresh_token=tokens.refresh_token,
        refresh_max_age=tokens.refresh_max_age,
    )
    return MemberSummary.of(outcome.member)


@router.post(
    "/login",
    response_model=MemberSummary,
    summary="사용자 로그인(USER 역할만)",
    responses=error_responses(400, 401, 403),
)
def login(
    body: LoginRequest, request: Request, response: Response, db: DbSession, clock: ClockDep
) -> MemberSummary:
    return _login(LoginPortal.USER, body, request, response, db, clock)


@router.post(
    "/admin-login",
    response_model=MemberSummary,
    summary="관리자 로그인(최고관리자·중간관리자·일반 관리자만)",
    responses=error_responses(400, 401, 403),
)
def admin_login(
    body: LoginRequest, request: Request, response: Response, db: DbSession, clock: ClockDep
) -> MemberSummary:
    return _login(LoginPortal.ADMIN, body, request, response, db, clock)


@router.post(
    "/refresh",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="토큰 갱신(리프레시 토큰 회전)",
    responses=error_responses(401, 403, 409),
)
def refresh(request: Request, db: DbSession, clock: ClockDep) -> Response:
    try:
        tokens = service.refresh(db, refresh_token=request.cookies.get(REFRESH_COOKIE), now=clock())
    except UnauthorizedError as exc:
        # 없거나·만료·폐기·재사용된 토큰: 401과 함께 두 쿠키를 지운다.
        rejected = error_response(exc.code, exc.message)
        clear_auth_cookies(rejected)
        return rejected
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    set_auth_cookies(
        response,
        access_token=tokens.access_token,
        access_max_age=tokens.access_max_age,
        refresh_token=tokens.refresh_token,
        refresh_max_age=tokens.refresh_max_age,
    )
    return response


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="로그아웃(현재 토큰 묶음 폐기, 두 쿠키 삭제)",
    responses=error_responses(403, 409),
)
def logout(
    request: Request,
    db: DbSession,
    clock: ClockDep,
    access_token: Annotated[str | None, Depends(access_token_cookie)],
) -> Response:
    service.logout(
        db,
        refresh_token=request.cookies.get(REFRESH_COOKIE),
        access_token=access_token,
        now=clock(),
    )
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_auth_cookies(response)
    return response


@router.get(
    "/me",
    response_model=MemberSummary,
    summary="로그인 상태 조회",
    responses=error_responses(401),
)
def read_me(session: AuthSessionDep) -> MemberSummary:
    return MemberSummary.of(session.member)


@router.post(
    "/password/change-temporary",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="임시 비밀번호를 새 비밀번호로 변경(현재 로그인 종료, 다시 로그인)",
    responses=error_responses(400, 401, 403, 409),
)
def change_temporary_password(
    body: TemporaryPasswordChangeRequest,
    session: AuthSessionDep,
    db: DbSession,
    clock: ClockDep,
) -> Response:
    service.change_temporary_password(db, session, new_password=body.new_password, now=clock())
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_auth_cookies(response)
    return response
