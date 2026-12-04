"""관리자 회원 관리 API(`/api/v1/admin/members`, 회원 관리 메뉴 `admin_members`).

`app.api`가 관리자 3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 각 API는
`require_permission(admin_members, <기능>)`으로 기능 실행권을 매 요청 확인한다.

- read: 검색 `POST /search`, 상세 `GET /{member_id}`, 이력 `POST /{member_id}/history`
- create: 신규 등록 `POST ""`
- update: 정보 수정 `PATCH /{member_id}`, 역할 변경 `PUT /{member_id}/role`, 임시 비밀번호 발급
  `POST /{member_id}/temporary-password`
- status: 활성·비활성 `PUT /{member_id}/status`
- delete: 삭제(소프트) `DELETE /{member_id}`
- 담당 구역(K6): 조회 `GET /{member_id}/zones`(read), 전체 교체 `PUT /{member_id}/zones`(update).
  사용자를 관리자 역할로 바꾸면(`PUT /{member_id}/role`) 남은 배정은 모두 해제된다.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response, status

from app.admin_members import service
from app.admin_members.schemas import (
    AdminCreateMemberRequest,
    AdminMemberDetail,
    AdminMemberItem,
    AdminMemberRoleRequest,
    AdminMemberSearchRequest,
    AdminMemberStatusRequest,
    AdminUpdateMemberRequest,
    MemberHistoryItem,
    MemberHistoryRequest,
    TemporaryPasswordResponse,
)
from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import error_responses
from app.core.pagination import Page
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.zones.schemas import AssignZonesRequest, MemberZonesResponse

router = APIRouter(prefix="/members", tags=["admin-members"])


_MENU = MenuKey.ADMIN_MEMBERS
CanRead = Annotated[Member, Depends(require_permission(_MENU, Action.READ))]
CanCreate = Annotated[Member, Depends(require_permission(_MENU, Action.CREATE))]
CanUpdate = Annotated[Member, Depends(require_permission(_MENU, Action.UPDATE))]
CanChangeStatus = Annotated[Member, Depends(require_permission(_MENU, Action.STATUS))]
CanDelete = Annotated[Member, Depends(require_permission(_MENU, Action.DELETE))]
MemberIdPath = Annotated[
    uuid.UUID, Path(description="회원 ID(UUID). 형식이 틀리면 400, 없거나 삭제된 회원은 404")
]

NO_STORE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


@router.post(
    "/search",
    response_model=Page[AdminMemberItem],
    summary="회원 검색(아이디·표시 이름, 역할·상태 필터, 삭제된 회원 제외, 가입일 최신순)",
    responses=error_responses(400, 401, 403),
)
def search_members(
    body: AdminMemberSearchRequest, member: CanRead, db: DbSession
) -> Page[AdminMemberItem]:
    return service.search(db, member, body)


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    response_model=AdminMemberDetail,
    summary="신규 회원 등록(일반 사용자·관리자 등록·활성)",
    responses=error_responses(400, 401, 403, 409),
)
def create_member(
    body: AdminCreateMemberRequest, member: CanCreate, db: DbSession, clock: ClockDep
) -> AdminMemberDetail:
    return service.create(db, member, body, clock())


@router.get(
    "/{member_id}",
    response_model=AdminMemberDetail,
    summary="회원 상세(이메일·휴대전화 전체 값)",
    responses=error_responses(400, 401, 403, 404),
)
def read_member(
    member_id: MemberIdPath, member: CanRead, db: DbSession, clock: ClockDep
) -> AdminMemberDetail:
    return service.get_detail(db, member, member_id, clock())


@router.patch(
    "/{member_id}",
    response_model=AdminMemberDetail,
    summary="회원 정보 수정(표시 이름·이메일·휴대전화만, 휴대전화 null이면 삭제)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def update_member(
    member_id: MemberIdPath,
    body: AdminUpdateMemberRequest,
    member: CanUpdate,
    db: DbSession,
    clock: ClockDep,
) -> AdminMemberDetail:
    return service.update_profile(db, member, member_id, body, clock())


@router.put(
    "/{member_id}/status",
    response_model=AdminMemberDetail,
    summary="회원 활성·비활성(비활성화하면 모든 로그인 종료, 같은 상태면 변경 없이 200)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def change_member_status(
    member_id: MemberIdPath,
    body: AdminMemberStatusRequest,
    member: CanChangeStatus,
    db: DbSession,
    clock: ClockDep,
) -> AdminMemberDetail:
    return service.change_status(db, member, member_id, body.status, clock())


@router.put(
    "/{member_id}/role",
    response_model=AdminMemberDetail,
    summary="회원 역할 변경(로그인 유지, 다음 요청부터 새 역할 권한)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def change_member_role(
    member_id: MemberIdPath,
    body: AdminMemberRoleRequest,
    member: CanUpdate,
    db: DbSession,
    clock: ClockDep,
) -> AdminMemberDetail:
    return service.change_role(db, member, member_id, body.role, clock())


@router.delete(
    "/{member_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    summary="회원 삭제(소프트 삭제, 모든 로그인 종료)",
    responses={
        status.HTTP_204_NO_CONTENT: {"description": "삭제 완료(본문 없음)"},
        **error_responses(400, 401, 403, 404, 409),
    },
)
def delete_member(
    member_id: MemberIdPath, member: CanDelete, db: DbSession, clock: ClockDep
) -> Response:
    service.delete(db, member, member_id, clock())
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{member_id}/temporary-password",
    response_model=TemporaryPasswordResponse,
    summary="임시 비밀번호 발급(한 번만 표시, 로그인 잠금 해제, 다음 로그인에서 변경 필요)",
    responses={
        status.HTTP_200_OK: {
            "description": "발급한 임시 비밀번호(캐시하지 않음)",
            "headers": {
                "Cache-Control": {
                    "description": "`no-store`(응답을 저장하지 않음)",
                    "schema": {"type": "string"},
                }
            },
        },
        **error_responses(400, 401, 403, 404, 409),
    },
)
def issue_temporary_password(
    member_id: MemberIdPath,
    member: CanUpdate,
    response: Response,
    db: DbSession,
    clock: ClockDep,
) -> TemporaryPasswordResponse:
    temporary = service.issue_temporary_password(db, member, member_id, clock())
    response.headers.update(NO_STORE_HEADERS)
    return TemporaryPasswordResponse(temporary_password=temporary)


@router.post(
    "/{member_id}/history",
    response_model=Page[MemberHistoryItem],
    summary="회원 이력(최신순, 삭제된 회원도 조회)",
    responses=error_responses(400, 401, 403, 404),
)
def read_member_history(
    member_id: MemberIdPath, body: MemberHistoryRequest, member: CanRead, db: DbSession
) -> Page[MemberHistoryItem]:
    return service.history(db, member_id, body)


@router.get(
    "/{member_id}/zones",
    response_model=MemberZonesResponse,
    summary="회원 담당 구역(K6, zone_id 순)",
    responses=error_responses(400, 401, 403, 404),
)
def read_member_zones(
    member_id: MemberIdPath, member: CanRead, db: DbSession
) -> MemberZonesResponse:
    return service.get_zones(db, member_id)


@router.put(
    "/{member_id}/zones",
    response_model=MemberZonesResponse,
    summary="회원 담당 구역 전체 교체(사용자 역할만, 빈 배열이면 모두 해제)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def assign_member_zones(
    member_id: MemberIdPath,
    body: AssignZonesRequest,
    member: CanUpdate,
    db: DbSession,
    clock: ClockDep,
) -> MemberZonesResponse:
    return service.assign_zones(db, member, member_id, body.zone_ids, clock())
