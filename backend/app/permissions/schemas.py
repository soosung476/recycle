"""권한·메뉴 API 요청·응답 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성).

- 역할은 `ApiRole`(소문자 super_admin·mid_admin·admin·user), 기능은 `Action`(소문자 7개), 범위는
  `Scope`(`access` 또는 기능 이름), 영역은 `ApiMenuArea`(소문자 user·admin)다.
- 요청의 알 수 없는 필드는 400으로 거부한다(`extra="forbid"`).
- `MenuNode`·`PermissionsResponse`는 프런트엔드 계약(`frontend/src/api/types.ts`)과 이름·모양이
  같다.
"""

import uuid
from enum import StrEnum
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.kst import KSTDateTime, check_range
from app.core.pagination import PageRequest
from app.members.schemas import ApiRole
from app.permissions.catalog import Action, MenuArea, Scope

MENU_NAME_MAX = 50
SORT_ORDER_MAX = 2_147_483_647  # DB INT 상한


class ApiMenuArea(StrEnum):
    """메뉴 영역(API 값). DB 값 USER·ADMIN에 대응한다."""

    USER = "user"
    ADMIN = "admin"

    @classmethod
    def of(cls, area: str) -> "ApiMenuArea":
        return cls(MenuArea(area).value.lower())


class HistoryKind(StrEnum):
    """권한 이력 종류: 권한 부여·회수 / 메뉴 설정 변경 / 위임 변경."""

    PERMISSION = "permission"
    MENU = "menu"
    DELEGATION = "delegation"


# ---- 내 메뉴(GET /api/v1/auth/permissions) ----


class MenuNode(BaseModel):
    """메뉴 트리 노드. 상위 메뉴는 `path` null·`actions` 빈 배열이다."""

    key: str = Field(examples=["dashboard"])
    name: str = Field(examples=["대시보드"])
    path: str | None = Field(description="화면 경로. 상위 메뉴는 null", examples=["/dashboard"])
    children: list["MenuNode"] = Field(description="하위 메뉴(정렬 순서). 하위 메뉴는 빈 배열")
    actions: list[Action] = Field(
        description="이 역할이 가진 실행권(메뉴의 사용 가능한 기능 중 부여된 것)"
    )


class PermissionsResponse(BaseModel):
    """로그인한 회원이 볼 수 있는 활성 메뉴와 실행권."""

    menus: list[MenuNode]


# ---- 역할 목록·역할별 권한(GET /api/v1/admin/permissions/roles[/{role}]) ----


class RoleSummary(BaseModel):
    role: ApiRole
    name: str = Field(examples=["일반 관리자"])
    manageable: bool = Field(
        description="요청자가 이 역할의 권한을 바꿀 수 있는지(낮은 역할이고, 최고관리자이거나 "
        "이 역할을 대상으로 한 유효한 위임이 있음)"
    )


class RoleListResponse(BaseModel):
    roles: list[RoleSummary] = Field(description="역할 4개(상위 역할부터)")


class PermissionCell(BaseModel):
    granted: bool
    editable: bool = Field(description="요청자가 이 칸을 바꿀 수 있는지")


class ActionCell(PermissionCell):
    action: Action


class RoleMenuPermission(BaseModel):
    """대상 역할의 메뉴 한 칸. 상위 메뉴는 `access` null·`actions` 빈 배열이다.

    고정 메뉴는 늘 접근(`granted` true)이며 바꿀 수 없다(`editable` false).
    """

    key: str
    name: str
    path: str | None
    is_active: bool
    is_fixed: bool
    access: PermissionCell | None
    actions: list[ActionCell] = Field(description="메뉴의 사용 가능한 기능마다 한 칸")
    children: list["RoleMenuPermission"]


class RolePermissionsResponse(BaseModel):
    role: ApiRole
    name: str
    area: ApiMenuArea = Field(description="이 역할이 쓰는 메뉴 영역(이 영역의 메뉴만 보냄)")
    manageable: bool
    menus: list[RoleMenuPermission]


class GrantRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    granted: bool = Field(description="true 부여, false 회수")


class PermissionChangeResponse(BaseModel):
    role: ApiRole
    menu_key: str
    scope: Scope = Field(description="`access`(메뉴 접근) 또는 기능 이름")
    granted: bool = Field(description="바뀐 뒤(또는 그대로인) 값")
    changed: bool = Field(description="실제로 바뀌었는지(같은 값이면 false, 이력 없음)")


# ---- 메뉴 설정(최고관리자) ----


class AdminMenuNode(BaseModel):
    key: str
    name: str
    path: str | None
    area: ApiMenuArea
    sort_order: int
    is_active: bool
    is_fixed: bool
    available_actions: list[Action]
    children: list["AdminMenuNode"]


class AdminMenuTree(BaseModel):
    menus: list[AdminMenuNode] = Field(description="사용자 영역 다음 관리자 영역, 각각 정렬 순서")


class UpdateMenuRequest(BaseModel):
    """보낸 항목만 바꾼다(null은 400)."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, description="앞뒤 공백 제거 후 1~50자")
    sort_order: int | None = Field(default=None, ge=0, le=SORT_ORDER_MAX, description="0 이상")
    is_active: bool | None = Field(default=None, description="고정 메뉴는 false 불가(MENU_FIXED)")

    @field_validator("name")
    @classmethod
    def _name(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("메뉴 이름을 입력하세요.")
        name = value.strip()
        if not name:
            raise ValueError("메뉴 이름을 입력하세요.")
        if len(name) > MENU_NAME_MAX:
            raise ValueError(f"메뉴 이름은 {MENU_NAME_MAX}자 이하로 입력하세요.")
        return name

    @field_validator("sort_order", "is_active")
    @classmethod
    def _not_null(cls, value: int | bool | None) -> int | bool:
        if value is None:
            raise ValueError("값을 입력하세요.")
        return value


# ---- 위임 ----


class DelegationItem(BaseModel):
    id: uuid.UUID
    grantee_role: ApiRole = Field(description="위임받는 역할")
    target_role: ApiRole = Field(description="관리 대상 하위 역할")
    menu_key: str
    menu_name: str
    scope: Scope = Field(description="`access`(메뉴 접근) 또는 기능 이름")
    is_active: bool
    changed_by_login_id: str | None = Field(description="마지막 변경자 아이디(시드는 null)")
    changed_by_display_name: str | None
    changed_at: KSTDateTime


class DelegationSearchRequest(PageRequest):
    model_config = ConfigDict(extra="forbid")

    grantee_role: ApiRole | None = None
    target_role: ApiRole | None = None
    menu_key: str | None = Field(default=None, max_length=50)
    is_active: bool | None = None


class CreateDelegationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grantee_role: ApiRole = Field(description="위임받는 역할(요청자보다 낮고 user가 아님)")
    target_role: ApiRole = Field(description="관리 대상 역할(위임받는 역할보다 낮음)")
    menu_key: str = Field(min_length=1, max_length=50)
    scope: Scope = Field(description="`access`(메뉴 접근) 또는 기능 이름")


class UpdateDelegationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_active: bool


# ---- 권한 이력 ----

HistoryValue = str | int | bool | None


class PermissionHistoryItem(BaseModel):
    id: uuid.UUID
    kind: HistoryKind
    role: ApiRole | None = Field(
        description="대상 역할: 권한 변경은 권한이 바뀐 역할, 위임 변경은 위임받는 역할, "
        "메뉴 설정 변경은 null"
    )
    target_role: ApiRole | None = Field(description="위임 변경의 관리 대상 역할(그 밖에는 null)")
    menu_key: str | None
    menu_name: str | None
    scope: Scope | None = Field(description="`access` 또는 기능 이름(메뉴 설정 변경은 null)")
    granted: bool | None = Field(
        description="권한: 부여 true·회수 false, 위임: 유효 true·무효 false, 메뉴 설정: null"
    )
    before: dict[str, HistoryValue] | None = Field(description="바뀐 항목의 변경 전 값")
    after: dict[str, HistoryValue] | None = Field(description="바뀐 항목의 변경 후 값")
    changed_by_login_id: str | None
    changed_by_display_name: str | None
    changed_at: KSTDateTime


class HistorySearchRequest(PageRequest):
    model_config = ConfigDict(extra="forbid")

    role: ApiRole | None = None
    menu_key: str | None = Field(default=None, max_length=50)
    kind: HistoryKind | None = None
    changed_from: KSTDateTime | None = Field(default=None, description="이 시각 이후(포함)")
    changed_to: KSTDateTime | None = Field(default=None, description="이 시각 이전(제외)")

    @model_validator(mode="after")
    def _range(self) -> Self:
        if self.changed_from is not None and self.changed_to is not None:
            check_range(self.changed_from, self.changed_to, field="changed_to")
        return self
