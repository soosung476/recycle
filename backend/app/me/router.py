"""내 정보 API(`/api/v1/me`). 로그인한 본인만 대상이며 다른 회원을 지정할 수 없다.

- `GET`·`PATCH /api/v1/me`: 내 정보 조회·수정(`MyProfile`)
- `PUT /api/v1/me/password`: 비밀번호 변경(다른 기기의 로그인 유지)
- `PUT /api/v1/me/password/temporary`: 임시 비밀번호 변경(변경 필요 표시가 있는 회원만, 현재 로그인
  종료). 임시 비밀번호 변경이 필요한 회원이 부를 수 있는 보호 API는
  `app.auth.constants.PASSWORD_CHANGE_ALLOWED_APIS`에 모아 둔다.
"""

from fastapi import APIRouter, Response, status

from app.auth import service as auth_service
from app.auth.cookies import clear_auth_cookies
from app.auth.dependencies import AuthContextDep, CurrentMember
from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import error_responses
from app.me import service
from app.me.schemas import (
    ChangePasswordRequest,
    ChangeTemporaryPasswordRequest,
    MyProfile,
    UpdateMyProfileRequest,
)

router = APIRouter(prefix="/me", tags=["me"])


@router.get(
    "",
    response_model=MyProfile,
    summary="내 정보 조회",
    responses=error_responses(401, 403),
)
def read_profile(member: CurrentMember) -> MyProfile:
    return MyProfile.of(member)


@router.patch(
    "",
    response_model=MyProfile,
    summary="내 정보 수정(표시 이름·이메일·휴대전화만, 휴대전화 null이면 삭제)",
    responses=error_responses(400, 401, 403, 409),
)
def update_profile(body: UpdateMyProfileRequest, member: CurrentMember, db: DbSession) -> MyProfile:
    return MyProfile.of(service.update_profile(db, member, body))


@router.put(
    "/password",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="비밀번호 변경(다른 기기의 로그인은 유지)",
    responses=error_responses(400, 401, 403, 409),
)
def change_password(body: ChangePasswordRequest, member: CurrentMember, db: DbSession) -> Response:
    service.change_password(
        db, member, current_password=body.current_password, new_password=body.new_password
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/password/temporary",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="임시 비밀번호를 새 비밀번호로 변경(현재 로그인 종료·두 쿠키 삭제, 다시 로그인)",
    responses=error_responses(400, 401, 403, 409),
)
def change_temporary_password(
    body: ChangeTemporaryPasswordRequest,
    context: AuthContextDep,
    db: DbSession,
    clock: ClockDep,
) -> Response:
    auth_service.change_temporary_password(db, context, new_password=body.new_password, now=clock())
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    clear_auth_cookies(response)
    return response
