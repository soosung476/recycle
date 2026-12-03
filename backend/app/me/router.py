"""내 정보 API(`/api/v1/me/*`). 로그인한 본인만 대상이며 다른 회원을 지정할 수 없다."""

from fastapi import APIRouter, Response, status

from app.auth.dependencies import CurrentMember
from app.core.db import DbSession
from app.core.errors import error_responses
from app.me import service
from app.me.schemas import PasswordChangeRequest, ProfileResponse, ProfileUpdateRequest

router = APIRouter(prefix="/me", tags=["me"])


@router.get(
    "/profile",
    response_model=ProfileResponse,
    summary="내 정보 조회",
    responses=error_responses(401, 403),
)
def read_profile(member: CurrentMember) -> ProfileResponse:
    return ProfileResponse.of(member)


@router.patch(
    "/profile",
    response_model=ProfileResponse,
    summary="내 정보 수정(표시 이름·이메일·휴대전화만)",
    responses=error_responses(400, 401, 403, 409),
)
def update_profile(
    body: ProfileUpdateRequest, member: CurrentMember, db: DbSession
) -> ProfileResponse:
    return ProfileResponse.of(service.update_profile(db, member, body))


@router.post(
    "/password",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="비밀번호 변경(다른 기기의 로그인은 유지)",
    responses=error_responses(400, 401, 403, 409),
)
def change_password(body: PasswordChangeRequest, member: CurrentMember, db: DbSession) -> Response:
    service.change_password(
        db, member, current_password=body.current_password, new_password=body.new_password
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
