"""권한·메뉴 API.

- `router`(`/api/v1/auth/*`): 내 메뉴·실행권 조회 `GET /api/v1/auth/permissions`(임시 비밀번호
  변경이 필요한 회원도 부를 수 있고 그때는 빈 목록).
- `admin_router`(`/api/v1/admin/permissions/*`, 권한·메뉴 관리 메뉴 `admin_permissions`): 역할 목록,
  역할별 권한 조회(read), 메뉴 접근권·기능 실행권 부여·회수(update), 위임 검색(read)·생성·변경
  (update), 권한 이력 검색(read).
- `admin_menus_router`(`/api/v1/admin/menus*`, 최고관리자만): 메뉴 트리 조회, 이름·순서·활성 변경.
  메뉴 추가·삭제 API는 없다(K9). 메뉴를 비활성화해도 최고관리자가 다시 켤 수 있도록 이 API는 메뉴
  권한이 아니라 역할로만 막는다.

두 관리자 라우터는 `app.api`가 관리자 3역할 전용 라우터(`require_admin_role`) 아래에 붙인다.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Path, status

from app.auth.dependencies import CurrentMember
from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import error_responses
from app.core.pagination import Page
from app.members.models import Member
from app.permissions import service
from app.permissions.catalog import Action, MenuKey, Scope
from app.permissions.dependencies import SuperAdmin, require_permission
from app.permissions.schemas import (
    AdminMenuNode,
    AdminMenuTree,
    CreateDelegationRequest,
    DelegationItem,
    DelegationSearchRequest,
    GrantRequest,
    HistorySearchRequest,
    PermissionChangeResponse,
    PermissionHistoryItem,
    PermissionsResponse,
    RoleListResponse,
    RolePermissionsResponse,
    UpdateDelegationRequest,
    UpdateMenuRequest,
)

router = APIRouter(prefix="/auth", tags=["auth"])
admin_router = APIRouter(prefix="/permissions", tags=["admin-permissions"])
admin_menus_router = APIRouter(prefix="/menus", tags=["admin-menus"])

CanRead = Annotated[Member, Depends(require_permission(MenuKey.ADMIN_PERMISSIONS, Action.READ))]
CanUpdate = Annotated[Member, Depends(require_permission(MenuKey.ADMIN_PERMISSIONS, Action.UPDATE))]
RolePath = Annotated[
    str,
    Path(description="대상 역할: super_admin·mid_admin·admin·user(그 밖은 404)", examples=["user"]),
]
MenuKeyPath = Annotated[
    str, Path(description="메뉴 키(없으면 404)", examples=[MenuKey.DASHBOARD.value])
]


@router.get(
    "/permissions",
    response_model=PermissionsResponse,
    summary="내 메뉴·실행권 조회(활성이고 접근 가능한 메뉴만, 임시 비밀번호 변경 필요 시 빈 목록)",
    responses=error_responses(401),
)
def read_my_permissions(member: CurrentMember, db: DbSession) -> PermissionsResponse:
    return PermissionsResponse(menus=service.my_menus(db, member))


# ---- 역할별 권한 ----


@admin_router.get(
    "/roles",
    response_model=RoleListResponse,
    summary="역할 목록과 요청자가 관리할 수 있는지 여부",
    responses=error_responses(401, 403),
)
def list_roles(member: CanRead, db: DbSession) -> RoleListResponse:
    return RoleListResponse(roles=service.list_roles(db, member))


@admin_router.get(
    "/roles/{role}",
    response_model=RolePermissionsResponse,
    summary="대상 역할의 메뉴별 접근권·실행권과 칸마다 요청자가 바꿀 수 있는지 여부",
    responses=error_responses(401, 403, 404),
)
def read_role_permissions(
    role: RolePath, member: CanRead, db: DbSession
) -> RolePermissionsResponse:
    return service.role_permissions(db, member, role)


@admin_router.put(
    "/roles/{role}/menus/{menu_key}/access",
    response_model=PermissionChangeResponse,
    summary="메뉴 접근권 부여·회수(같은 값이면 변경·이력 없이 200)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def change_access(
    role: RolePath,
    menu_key: MenuKeyPath,
    body: GrantRequest,
    member: CanUpdate,
    db: DbSession,
    clock: ClockDep,
) -> PermissionChangeResponse:
    return service.change_permission(
        db,
        member,
        role_value=role,
        menu_key=menu_key,
        scope=Scope.ACCESS,
        granted=body.granted,
        now=clock(),
    )


@admin_router.put(
    "/roles/{role}/menus/{menu_key}/actions/{action}",
    response_model=PermissionChangeResponse,
    summary="기능 실행권 부여·회수(같은 값이면 변경·이력 없이 200)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def change_action(
    role: RolePath,
    menu_key: MenuKeyPath,
    action: Annotated[Action, Path(description="기능(메뉴에 없는 기능은 400)")],
    body: GrantRequest,
    member: CanUpdate,
    db: DbSession,
    clock: ClockDep,
) -> PermissionChangeResponse:
    return service.change_permission(
        db,
        member,
        role_value=role,
        menu_key=menu_key,
        scope=Scope.of(action),
        granted=body.granted,
        now=clock(),
    )


# ---- 위임 ----


@admin_router.post(
    "/delegations/search",
    response_model=Page[DelegationItem],
    summary="위임 검색",
    responses=error_responses(400, 401, 403),
)
def search_delegations(
    body: DelegationSearchRequest, member: CanRead, db: DbSession
) -> Page[DelegationItem]:
    return service.search_delegations(db, body)


@admin_router.post(
    "/delegations",
    status_code=status.HTTP_201_CREATED,
    response_model=DelegationItem,
    summary="위임 생성(최고관리자·중간관리자)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def create_delegation(
    body: CreateDelegationRequest, member: CanUpdate, db: DbSession, clock: ClockDep
) -> DelegationItem:
    return service.create_delegation(db, member, body, clock())


@admin_router.patch(
    "/delegations/{delegation_id}",
    response_model=DelegationItem,
    summary="위임 유효 여부 변경(끄면 다음 요청부터 그 범위를 못 바꿈, 이미 바꾼 권한은 그대로)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def update_delegation(
    delegation_id: uuid.UUID,
    body: UpdateDelegationRequest,
    member: CanUpdate,
    db: DbSession,
    clock: ClockDep,
) -> DelegationItem:
    return service.update_delegation(db, member, delegation_id, body.is_active, clock())


# ---- 이력 ----


@admin_router.post(
    "/history/search",
    response_model=Page[PermissionHistoryItem],
    summary="권한 변경 이력 검색(최신순)",
    responses=error_responses(400, 401, 403),
)
def search_history(
    body: HistorySearchRequest, member: CanRead, db: DbSession
) -> Page[PermissionHistoryItem]:
    return service.search_history(db, body)


# ---- 메뉴 설정(최고관리자) ----


@admin_menus_router.get(
    "",
    response_model=AdminMenuTree,
    summary="메뉴 전체 트리(최고관리자)",
    responses=error_responses(401, 403),
)
def read_menu_tree(member: SuperAdmin, db: DbSession) -> AdminMenuTree:
    return AdminMenuTree(menus=service.menu_tree(db))


@admin_menus_router.patch(
    "/{menu_key}",
    response_model=AdminMenuNode,
    summary="메뉴 이름·순서·활성 변경(최고관리자, 고정 메뉴는 비활성화 불가)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def update_menu(
    menu_key: MenuKeyPath,
    body: UpdateMenuRequest,
    member: SuperAdmin,
    db: DbSession,
    clock: ClockDep,
) -> AdminMenuNode:
    return service.update_menu(db, member, menu_key, body, clock())
