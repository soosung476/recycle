"""권한 카탈로그: 기능(실행권) 7개, 메뉴 키·트리(2단계), 기본 권한표, 기본 위임(명세 5절·7.2절).

이후 스토리는 이 모듈의 상수로 권한을 검사한다. 예:

    from app.permissions.catalog import Action, MenuKey
    from app.permissions.dependencies import require_permission

    @router.post("/apply", dependencies=[Depends(require_permission(MenuKey.ADMIN_RESULTS,
                                                                    Action.APPLY))])

- 메뉴 키·경로·이름·순서는 프런트엔드 계약과 같다. 키와 구조(경로·상위·영역·사용 가능한 기능·
  고정 여부)는 코드가 정하고, 관리자는 이름·순서·활성 여부만 바꾼다(K9: 메뉴 추가·삭제 없음).
- 기능 값(API·DB)은 소문자다(K5·K11).
- 고정 메뉴(두 '내 계정'과 그 하위)는 해당 영역 역할이 늘 접근한다. 권한 부여·회수·비활성화를 할 수
  없다(`MENU_FIXED`). `/api/v1/me` 계열 API는 메뉴 권한 없이 로그인만 확인한다.
"""

from dataclasses import dataclass
from enum import StrEnum

from app.members.constants import ADMIN_ROLE_CODES, RoleCode


class Action(StrEnum):
    """기능 실행권 7개(명세 R-2 순서). 메뉴별 응답의 순서는 그 메뉴의 사용 가능한 기능 순서를
    따른다."""

    READ = "read"  # 조회
    CREATE = "create"  # 등록
    UPDATE = "update"  # 수정
    DELETE = "delete"  # 삭제(소프트 삭제)
    DOWNLOAD = "download"  # 다운로드
    APPLY = "apply"  # 파일 반영
    STATUS = "status"  # 상태 변경


ACTION_ORDER: tuple[Action, ...] = tuple(Action)


class Scope(StrEnum):
    """위임·이력의 범위: 메뉴 접근(`access`) 또는 기능 하나."""

    ACCESS = "access"
    READ = Action.READ.value
    CREATE = Action.CREATE.value
    UPDATE = Action.UPDATE.value
    DELETE = Action.DELETE.value
    DOWNLOAD = Action.DOWNLOAD.value
    APPLY = Action.APPLY.value
    STATUS = Action.STATUS.value

    @property
    def action(self) -> Action | None:
        """기능 범위면 그 기능, 메뉴 접근이면 None."""
        return None if self is Scope.ACCESS else Action(self.value)

    @classmethod
    def of(cls, action: Action | None) -> "Scope":
        return cls.ACCESS if action is None else cls(action.value)


SCOPE_ORDER: tuple[Scope, ...] = tuple(Scope)


class MenuArea(StrEnum):
    """메뉴 영역(DB 값). 관리자 영역은 관리자 3역할, 사용자 영역은 `USER`만 쓴다."""

    USER = "USER"
    ADMIN = "ADMIN"


def area_of_role(code: RoleCode) -> MenuArea:
    return MenuArea.ADMIN if code in ADMIN_ROLE_CODES else MenuArea.USER


class MenuKey(StrEnum):
    """메뉴 키(고정). 이후 스토리가 이 키로 권한을 검사한다."""

    # 사용자 영역
    USER_ANALYSIS = "user_analysis"
    DASHBOARD = "dashboard"
    BINS = "bins"
    USER_ACCOUNT = "user_account"
    MY_PROFILE = "my_profile"
    MY_PASSWORD = "my_password"
    # 관리자 영역
    ADMIN_ANALYSIS = "admin_analysis"
    ADMIN_DASHBOARD = "admin_dashboard"
    ADMIN_BINS = "admin_bins"
    ADMIN_OPERATIONS = "admin_operations"
    ADMIN_REQUESTS = "admin_requests"
    ADMIN_RESULTS = "admin_results"
    ADMIN_RAW_DATA = "admin_raw_data"
    ADMIN_SYSTEM = "admin_system"
    ADMIN_MEMBERS = "admin_members"
    ADMIN_PERMISSIONS = "admin_permissions"
    ADMIN_ACCOUNT = "admin_account"
    ADMIN_MY_PROFILE = "admin_my_profile"
    ADMIN_MY_PASSWORD = "admin_my_password"


@dataclass(frozen=True)
class MenuSpec:
    key: MenuKey
    name: str
    path: str | None  # 상위 메뉴는 None
    parent: MenuKey | None  # 하위 메뉴만 상위 키를 가진다
    area: MenuArea
    sort_order: int  # 형제 메뉴 사이의 표시 순서(기본값, 관리자가 바꿀 수 있음)
    # 사용 가능한 기능. 순서는 명세(R-3) 나열 순서이고 응답의 `actions`도 이 순서를 따른다.
    actions: tuple[Action, ...] = ()
    is_fixed: bool = False

    @property
    def is_parent(self) -> bool:
        return self.parent is None


def _group(key: MenuKey, name: str, area: MenuArea, order: int, *, fixed: bool = False) -> MenuSpec:
    return MenuSpec(key, name, None, None, area, order, (), fixed)


def _leaf(
    key: MenuKey,
    name: str,
    path: str,
    parent: MenuKey,
    area: MenuArea,
    order: int,
    actions: tuple[Action, ...] = (),
    *,
    fixed: bool = False,
) -> MenuSpec:
    return MenuSpec(key, name, path, parent, area, order, actions, fixed)


_U, _A = MenuArea.USER, MenuArea.ADMIN
_K = MenuKey
_R, _C, _UP, _DEL, _DL, _AP, _ST = (
    Action.READ,
    Action.CREATE,
    Action.UPDATE,
    Action.DELETE,
    Action.DOWNLOAD,
    Action.APPLY,
    Action.STATUS,
)

# 메뉴 트리(R-3). 상위 메뉴 다음에 그 하위 메뉴를 나열 순서대로 둔다(부모가 자식보다 먼저).
MENU_SPECS: tuple[MenuSpec, ...] = (
    # 사용자 영역
    _group(_K.USER_ANALYSIS, "분석", _U, 1),
    _leaf(_K.DASHBOARD, "대시보드", "/dashboard", _K.USER_ANALYSIS, _U, 1, (_R,)),
    _leaf(_K.BINS, "수거함", "/bins", _K.USER_ANALYSIS, _U, 2, (_R, _C)),
    _group(_K.USER_ACCOUNT, "내 계정", _U, 2, fixed=True),
    _leaf(_K.MY_PROFILE, "내 정보", "/me", _K.USER_ACCOUNT, _U, 1, fixed=True),
    _leaf(_K.MY_PASSWORD, "비밀번호 변경", "/me/password", _K.USER_ACCOUNT, _U, 2, fixed=True),
    # 관리자 영역
    _group(_K.ADMIN_ANALYSIS, "분석", _A, 1),
    _leaf(_K.ADMIN_DASHBOARD, "대시보드", "/admin/dashboard", _K.ADMIN_ANALYSIS, _A, 1, (_R,)),
    _leaf(_K.ADMIN_BINS, "수거함", "/admin/bins", _K.ADMIN_ANALYSIS, _A, 2, (_R,)),
    _group(_K.ADMIN_OPERATIONS, "운영", _A, 2),
    _leaf(
        _K.ADMIN_REQUESTS,
        "조치 요청 관리",
        "/admin/requests",
        _K.ADMIN_OPERATIONS,
        _A,
        1,
        (_R, _ST),
    ),
    _leaf(
        _K.ADMIN_RESULTS,
        "전처리 결과 관리",
        "/admin/results",
        _K.ADMIN_OPERATIONS,
        _A,
        2,
        (_R, _AP, _DL),
    ),
    _leaf(
        _K.ADMIN_RAW_DATA,
        "별도 데이터 관리",
        "/admin/raw-data",
        _K.ADMIN_OPERATIONS,
        _A,
        3,
        (_R,),
    ),
    _group(_K.ADMIN_SYSTEM, "시스템", _A, 3),
    _leaf(
        _K.ADMIN_MEMBERS,
        "회원 관리",
        "/admin/members",
        _K.ADMIN_SYSTEM,
        _A,
        1,
        (_R, _C, _UP, _DEL, _ST),
    ),
    _leaf(
        _K.ADMIN_PERMISSIONS,
        "권한·메뉴 관리",
        "/admin/permissions",
        _K.ADMIN_SYSTEM,
        _A,
        2,
        (_R, _UP),
    ),
    _group(_K.ADMIN_ACCOUNT, "내 계정", _A, 4, fixed=True),
    _leaf(_K.ADMIN_MY_PROFILE, "내 정보", "/admin/me", _K.ADMIN_ACCOUNT, _A, 1, fixed=True),
    _leaf(
        _K.ADMIN_MY_PASSWORD,
        "비밀번호 변경",
        "/admin/me/password",
        _K.ADMIN_ACCOUNT,
        _A,
        2,
        fixed=True,
    ),
)

MENU_SPEC_BY_KEY: dict[MenuKey, MenuSpec] = {spec.key: spec for spec in MENU_SPECS}
FIXED_MENU_KEYS: frozenset[MenuKey] = frozenset(spec.key for spec in MENU_SPECS if spec.is_fixed)


def assignable_menus(area: MenuArea) -> tuple[MenuSpec, ...]:
    """권한을 주고받는 메뉴: 그 영역의 고정이 아닌 하위 메뉴(나열 순서)."""
    return tuple(
        spec
        for spec in MENU_SPECS
        if spec.area is area and not spec.is_parent and not spec.is_fixed
    )


# ---- 기본 권한표(R-5): 역할 -> {접근권을 주는 메뉴: 그 메뉴에서 주는 기능} ----

RolePermissions = dict[MenuKey, tuple[Action, ...]]

_MID_ADMIN_PERMISSIONS: RolePermissions = {
    _K.ADMIN_DASHBOARD: (_R,),
    _K.ADMIN_BINS: (_R,),
    _K.ADMIN_REQUESTS: (_R, _ST),
    _K.ADMIN_RESULTS: (_R, _AP, _DL),
    _K.ADMIN_RAW_DATA: (_R,),
    _K.ADMIN_MEMBERS: (_R, _C, _UP, _ST),
    _K.ADMIN_PERMISSIONS: (_R, _UP),
}

DEFAULT_ROLE_PERMISSIONS: dict[RoleCode, RolePermissions] = {
    # 관리자 영역 모든 메뉴 접근과 각 메뉴의 사용 가능한 모든 기능
    RoleCode.SUPER_ADMIN: {spec.key: spec.actions for spec in assignable_menus(MenuArea.ADMIN)},
    RoleCode.MIDDLE_ADMIN: _MID_ADMIN_PERMISSIONS,
    # 중간관리자와 같되 전처리 결과 관리는 조회·다운로드만
    RoleCode.ADMIN: {**_MID_ADMIN_PERMISSIONS, _K.ADMIN_RESULTS: (_R, _DL)},
    RoleCode.USER: {_K.DASHBOARD: (_R,), _K.BINS: (_R, _C)},
}


# ---- 기본 위임(R-5, K2·K3: 역할 단위, 유효 여부만) ----


@dataclass(frozen=True)
class DelegationSpec:
    grantee: RoleCode  # 위임받는 역할
    target: RoleCode  # 관리 대상 하위 역할
    menu: MenuKey
    scope: Scope


def _access_and_actions(
    grantee: RoleCode, target: RoleCode, permissions: RolePermissions
) -> list[DelegationSpec]:
    specs: list[DelegationSpec] = []
    for menu, actions in permissions.items():
        specs.append(DelegationSpec(grantee, target, menu, Scope.ACCESS))
        specs.extend(DelegationSpec(grantee, target, menu, Scope.of(action)) for action in actions)
    return specs


def _user_menus_with_all_actions() -> RolePermissions:
    return {spec.key: spec.actions for spec in assignable_menus(MenuArea.USER)}


DEFAULT_DELEGATIONS: tuple[DelegationSpec, ...] = (
    # 최고관리자 -> 중간관리자: 일반 관리자의 관리자 메뉴 접근과 중간관리자가 가진 기능 범위
    *_access_and_actions(
        RoleCode.MIDDLE_ADMIN,
        RoleCode.ADMIN,
        {
            spec.key: _MID_ADMIN_PERMISSIONS.get(spec.key, ())
            for spec in assignable_menus(MenuArea.ADMIN)
        },
    ),
    # 최고관리자 -> 중간관리자: 사용자의 사용자 메뉴 접근과 모든 사용 가능 기능
    *_access_and_actions(RoleCode.MIDDLE_ADMIN, RoleCode.USER, _user_menus_with_all_actions()),
    # 최고관리자 -> 일반 관리자: 사용자의 사용자 메뉴 접근과 모든 사용 가능 기능
    *_access_and_actions(RoleCode.ADMIN, RoleCode.USER, _user_menus_with_all_actions()),
)
