"""인증 API. 토큰은 쿠키로만 주고 JSON 본문에는 넣지 않는다.

- `router`(`/api/v1/auth/*`): 가입, 사용자 로그인, 갱신, 로그아웃, 로그인 상태 조회. 갱신·로그아웃은
  사용자·관리자 영역이 함께 쓴다(리프레시 쿠키 Path가 `/api/v1/auth`).
- `admin_router`(`/api/v1/admin/auth/*`, `app.api`가 `/admin` 아래에 붙임): 관리자 로그인.

상태를 바꾸는 API는 모두 POST다(GET으로 부르면 405).
"""

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response, status

from app.auth import service
from app.auth.constants import LoginPortal
from app.auth.cookies import REFRESH_COOKIE, clear_auth_cookies, set_auth_cookies
from app.auth.dependencies import AuthContextDep, access_token_cookie
from app.auth.schemas import AuthSession, LoginRequest, RefreshResponse, SignupRequest
from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import UnauthorizedError, error_response, error_responses

router = APIRouter(prefix="/auth", tags=["auth"])
admin_router = APIRouter(prefix="/auth", tags=["admin-auth"])

LOGIN_FAILURE_DESCRIPTION = (
    "로그인 실패 `INVALID_CREDENTIALS`(없는 아이디·틀린 비밀번호·잠김·비활성·삭제 계정, "
    "다른 로그인 영역의 계정 모두 같은 본문)"
)


@router.post(
    "/signup",
    status_code=status.HTTP_201_CREATED,
    response_class=Response,
    summary="회원 가입(USER 역할, 바로 사용 가능)",
    responses={
        status.HTTP_201_CREATED: {"description": "가입 완료(본문 없음, 토큰 쿠키 없음)"},
        **error_responses(400, 403, 409),
    },
)
def signup(body: SignupRequest, db: DbSession) -> Response:
    service.signup(db, body.to_new_member())
    return Response(status_code=status.HTTP_201_CREATED)


def _login(
    portal: LoginPortal,
    body: LoginRequest,
    request: Request,
    response: Response,
    db: DbSession,
    clock: ClockDep,
) -> AuthSession:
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
    return AuthSession.of(outcome.member, tokens.access_expires_at)


def _login_responses() -> dict[int | str, dict[str, object]]:
    responses = error_responses(400, 401, 403)
    responses[401] = {**responses[401], "description": LOGIN_FAILURE_DESCRIPTION}
    return responses


@router.post(
    "/login",
    response_model=AuthSession,
    summary="사용자 로그인(USER 역할만)",
    responses=_login_responses(),
)
def login(
    body: LoginRequest, request: Request, response: Response, db: DbSession, clock: ClockDep
) -> AuthSession:
    return _login(LoginPortal.USER, body, request, response, db, clock)


@admin_router.post(
    "/login",
    response_model=AuthSession,
    summary="관리자 로그인(최고관리자·중간관리자·일반 관리자만)",
    responses=_login_responses(),
)
def admin_login(
    body: LoginRequest, request: Request, response: Response, db: DbSession, clock: ClockDep
) -> AuthSession:
    return _login(LoginPortal.ADMIN, body, request, response, db, clock)


@router.post(
    "/refresh",
    response_model=RefreshResponse,
    summary="토큰 갱신(리프레시 토큰 회전, 사용자·관리자 공통)",
    responses=error_responses(401, 403, 409),
)
def refresh(
    request: Request, response: Response, db: DbSession, clock: ClockDep
) -> RefreshResponse | Response:
    try:
        tokens = service.refresh(db, refresh_token=request.cookies.get(REFRESH_COOKIE), now=clock())
    except UnauthorizedError as exc:
        # 없거나·만료·폐기·재사용된 토큰: 401과 함께 두 쿠키를 지운다.
        rejected = error_response(exc.code, exc.message)
        clear_auth_cookies(rejected)
        return rejected
    set_auth_cookies(
        response,
        access_token=tokens.access_token,
        access_max_age=tokens.access_max_age,
        refresh_token=tokens.refresh_token,
        refresh_max_age=tokens.refresh_max_age,
    )
    return RefreshResponse(access_expires_at=tokens.access_expires_at)


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="로그아웃(현재 토큰 묶음 폐기, 두 쿠키 삭제, 사용자·관리자 공통)",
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
    response_model=AuthSession,
    summary="로그인 상태 조회(임시 비밀번호 변경이 필요한 회원도 조회 가능)",
    responses=error_responses(401),
)
def read_me(context: AuthContextDep) -> AuthSession:
    return AuthSession.of(context.member, context.access_expires_at)
