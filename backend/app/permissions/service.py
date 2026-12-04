"""권한 서비스: 시드, 권한 검사, 내 메뉴, 역할별 권한 조회·변경, 메뉴 설정, 위임, 이력 조회.

규칙(명세 5절·7.2절):
- 권한은 역할 단위(K1). 메뉴와 그 상위 메뉴가 모두 활성이고, 역할에 메뉴 접근권과 해당 기능
  실행권이 있어야 통과한다. 매 요청 DB에서 읽는다(K10, 캐시 없음).
- 권한 변경: 대상 역할은 요청자보다 낮아야 한다. 최고관리자는 하위 세 역할을, 중간관리자·일반
  관리자는 자기 역할의 유효한 위임 범위(같은 대상 역할·메뉴·범위)만 바꾼다. 관리자 영역 메뉴는
  관리자 역할에만, 사용자 영역 메뉴는 `USER`에만 준다.
- 검사 순서: 없는 역할·메뉴(404) -> 동급·상위 역할(403) -> 메뉴·기능 구조 오류(400) -> 위임 범위
  밖(403) -> 같은 값이면 변경 없이 200(이력 없음). 거부되면 아무것도 저장하지 않는다.

동시 변경(MariaDB REPEATABLE READ, `innodb_snapshot_isolation=ON`): 검사용 조회를 마친 트랜잭션을
끝내고(rollback), 새 트랜잭션의 첫 문장으로 바꿀 행을 잠근다(SELECT … FOR UPDATE). 같은 칸을 처음
부여하는 두 요청이 함께 INSERT하면 고유 제약 위반·교착이 나므로 `retry_on_conflict`로 롤백하고
다시 한다(다시 할 때는 먼저 커밋한 행을 보고 같은 값이면 변경 없이 끝남).

커밋은 이 모듈이 한다(시드 함수는 커밋하지 않음: `app.cli`가 한 트랜잭션으로 커밋).
"""

import json
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.orm import Session

from app.core.db import is_lock_conflict, retry_on_conflict
from app.core.errors import (
    BadRequestError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
)
from app.core.pagination import Page
from app.members import repository as members_repository
from app.members.constants import RoleCode
from app.members.models import Member, Role
from app.members.schemas import ApiRole, api_role, role_code_of
from app.permissions import repository
from app.permissions.catalog import (
    DEFAULT_DELEGATIONS,
    DEFAULT_ROLE_PERMISSIONS,
    MENU_SPECS,
    Action,
    MenuArea,
    Scope,
    area_of_role,
)
from app.permissions.models import (
    Delegation,
    Menu,
    PermissionHistory,
    RoleMenuAccess,
    RoleMenuAction,
    join_actions,
    parse_actions,
)
from app.permissions.schemas import (
    ActionCell,
    AdminMenuNode,
    ApiMenuArea,
    CreateDelegationRequest,
    DelegationItem,
    DelegationSearchRequest,
    HistoryKind,
    HistorySearchRequest,
    MenuNode,
    PermissionCell,
    PermissionChangeResponse,
    PermissionHistoryItem,
    RoleMenuPermission,
    RolePermissionsResponse,
    RoleSummary,
    UpdateMenuRequest,
)

logger = logging.getLogger(__name__)


def is_write_conflict(exc: DBAPIError) -> bool:
    """다시 하면 되는 쓰기 충돌: 잠금 충돌 또는 같은 행을 다른 요청이 먼저 넣은 고유 제약 위반."""
    return isinstance(exc, IntegrityError) or is_lock_conflict(exc)


@dataclass(frozen=True)
class Actor:
    """요청자 값(트랜잭션을 끝낸 뒤에도 쓰도록 ORM 객체에서 미리 꺼내 둔다)."""

    member_id: uuid.UUID
    role_id: uuid.UUID
    role_code: RoleCode
    level: int

    @classmethod
    def of(cls, member: Member) -> "Actor":
        role = member.role
        return cls(member_id=member.id, role_id=role.id, role_code=role.role_code, level=role.level)

    @property
    def is_super_admin(self) -> bool:
        return self.role_code is RoleCode.SUPER_ADMIN


# ---- 시드(커밋하지 않음) ----


@dataclass(frozen=True)
class MenuSeedResult:
    added: int
    updated: int
    total: int


def seed_menus(db: Session) -> MenuSeedResult:
    """카탈로그 메뉴를 넣는다. 이미 있는 메뉴는 구조(경로·상위·영역·사용 가능한 기능·고정 여부)만
    카탈로그에 맞추고, 관리자가 바꾸는 이름·순서·활성 여부는 덮어쓰지 않는다."""
    menus = {menu.key: menu for menu in repository.list_menus(db)}
    added = updated = 0
    for spec in MENU_SPECS:  # 상위 메뉴가 하위 메뉴보다 먼저 나온다
        parent_id = menus[spec.parent.value].id if spec.parent is not None else None
        structure = (
            spec.path,
            parent_id,
            spec.area.value,
            join_actions(spec.actions),
            spec.is_fixed,
        )
        menu = menus.get(spec.key.value)
        if menu is None:
            menu = Menu(
                key=spec.key.value,
                name=spec.name,
                sort_order=spec.sort_order,
                is_active=True,
            )
            _apply_structure(menu, structure)
            repository.add_menu(db, menu)
            db.flush()  # 하위 메뉴가 상위 메뉴 ID를 쓴다
            menus[menu.key] = menu
            added += 1
        elif _structure_of(menu) != structure:
            _apply_structure(menu, structure)
            updated += 1
    db.flush()
    return MenuSeedResult(added=added, updated=updated, total=len(menus))


def _structure_of(menu: Menu) -> tuple[Any, ...]:
    return (menu.path, menu.parent_id, menu.area, menu.available_actions, bool(menu.is_fixed))


def _apply_structure(menu: Menu, structure: tuple[Any, ...]) -> None:
    menu.path, menu.parent_id, menu.area, menu.available_actions, menu.is_fixed = structure


def _roles_by_code(db: Session) -> dict[RoleCode, Role]:
    roles = {role.role_code: role for role in members_repository.list_roles(db)}
    missing = set(RoleCode) - set(roles)
    if missing:
        raise RuntimeError("역할이 없습니다. 역할 시드를 먼저 실행하세요.")
    return roles


def _menu_ids_by_key(db: Session) -> dict[str, uuid.UUID]:
    return {menu.key: menu.id for menu in repository.list_menus(db)}


@dataclass(frozen=True)
class PermissionSeedResult:
    access_added: int
    actions_added: int


def seed_default_permissions(db: Session, now: datetime) -> PermissionSeedResult:
    """기본 권한표의 행 중 없는 행만 부여 상태로 넣는다(회수한 행은 그대로 둠)."""
    roles = _roles_by_code(db)
    menu_ids = _menu_ids_by_key(db)
    existing_access = repository.access_keys(db)
    existing_actions = repository.action_keys(db)
    access_added = actions_added = 0
    for code, permissions in DEFAULT_ROLE_PERMISSIONS.items():
        role_id = roles[code].id
        for menu_key, actions in permissions.items():
            menu_id = menu_ids[menu_key.value]
            if (role_id, menu_id) not in existing_access:
                repository.add(
                    db,
                    RoleMenuAccess(role_id=role_id, menu_id=menu_id, granted=True, updated_at=now),
                )
                access_added += 1
            for action in actions:
                if (role_id, menu_id, action.value) not in existing_actions:
                    repository.add(
                        db,
                        RoleMenuAction(
                            role_id=role_id,
                            menu_id=menu_id,
                            action=action.value,
                            granted=True,
                            updated_at=now,
                        ),
                    )
                    actions_added += 1
    db.flush()
    return PermissionSeedResult(access_added=access_added, actions_added=actions_added)


@dataclass(frozen=True)
class DelegationSeedResult:
    added: int
    total: int


def seed_default_delegations(db: Session, now: datetime) -> DelegationSeedResult:
    """기본 위임 중 없는 행만 유효 상태로 넣는다(관리자가 끈 위임은 그대로 둠)."""
    roles = _roles_by_code(db)
    menu_ids = _menu_ids_by_key(db)
    existing = repository.delegation_keys(db)
    added = 0
    for spec in DEFAULT_DELEGATIONS:
        key = (
            roles[spec.grantee].id,
            roles[spec.target].id,
            menu_ids[spec.menu.value],
            spec.scope.value,
        )
        if key in existing:
            continue
        grantee_id, target_id, menu_id, scope = key
        repository.add(
            db,
            Delegation(
                grantee_role_id=grantee_id,
                target_role_id=target_id,
                menu_id=menu_id,
                scope=scope,
                is_active=True,
                changed_by_member_id=None,
                changed_at=now,
            ),
        )
        existing.add(key)
        added += 1
    db.flush()
    return DelegationSeedResult(added=added, total=len(existing))


# ---- 권한 검사(require_permission) ----


def has_permission(db: Session, member: Member, menu_key: str, action: Action | None) -> bool:
    """메뉴·상위 메뉴 활성, 영역 일치, 접근권(고정 메뉴는 늘 있음), 기능 실행권을 확인한다."""
    role = member.role
    row = repository.find_permission_row(
        db, role.id, menu_key, action.value if action is not None else None
    )
    if row is None or not row.is_active:
        return False
    if row.has_parent and not row.parent_active:
        return False
    if row.area != area_of_role(role.role_code).value:
        return False
    if not (row.is_fixed or row.access_granted):
        return False
    if action is None:
        return True
    return action in parse_actions(row.available_actions) and bool(row.action_granted)


# ---- 내 메뉴(GET /api/v1/auth/permissions) ----


def _children_by_parent(menus: list[Menu]) -> dict[uuid.UUID | None, list[Menu]]:
    grouped: dict[uuid.UUID | None, list[Menu]] = {}
    for menu in menus:  # 이미 정렬 순서
        grouped.setdefault(menu.parent_id, []).append(menu)
    return grouped


def my_menus(db: Session, member: Member) -> list[MenuNode]:
    """회원 역할이 볼 수 있는 활성 메뉴 트리. 임시 비밀번호 변경이 필요하면 빈 목록."""
    if member.must_change_password:
        return []
    role = member.role
    area = area_of_role(role.role_code).value
    menus = repository.list_menus(db)
    granted = repository.granted_menu_ids(db, role.id)
    actions = repository.granted_actions(db, role.id)
    grouped = _children_by_parent(menus)

    nodes: list[MenuNode] = []
    for parent in grouped.get(None, []):
        if parent.area != area or not parent.is_active:
            continue
        children = [
            MenuNode(
                key=child.key,
                name=child.name,
                path=child.path,
                children=[],
                actions=[a for a in child.actions if a.value in actions.get(child.id, set())],
            )
            for child in grouped.get(parent.id, [])
            if child.is_active and (child.is_fixed or child.id in granted)
        ]
        if children:
            nodes.append(
                MenuNode(key=parent.key, name=parent.name, path=None, children=children, actions=[])
            )
    return nodes


# ---- 변경 권한 판단 ----


def _get_role(db: Session, role: ApiRole | str) -> Role:
    try:
        code = role_code_of(ApiRole(role))
    except ValueError:
        raise NotFoundError("역할을 찾을 수 없습니다.") from None
    found = members_repository.get_role(db, code)
    if found is None:
        raise NotFoundError("역할을 찾을 수 없습니다.")
    return found


def _get_menu(db: Session, menu_key: str, *, field: str | None = None) -> Menu:
    menu = repository.get_menu_by_key(db, menu_key)
    if menu is None:
        raise NotFoundError("메뉴를 찾을 수 없습니다.", field=field)
    return menu


def _check_assignable(
    menu: Menu, target: Role, scope: Scope, *, menu_field: str | None, scope_field: str | None
) -> None:
    """권한·위임을 줄 수 있는 칸인지(고정 메뉴·상위 메뉴·영역·사용 가능한 기능). 아니면 400.

    고정 메뉴는 상위('내 계정')든 하위든 `MENU_FIXED`다(R-4).
    """
    if menu.is_fixed:
        raise BadRequestError(code=ErrorCode.MENU_FIXED, field=menu_field)
    if menu.is_parent:
        raise BadRequestError(code=ErrorCode.PARENT_MENU_NOT_ASSIGNABLE, field=menu_field)
    if menu.area != area_of_role(target.role_code).value:
        raise BadRequestError(code=ErrorCode.MENU_AREA_MISMATCH, field=menu_field)
    action = scope.action
    if action is not None and action not in menu.actions:
        raise BadRequestError(code=ErrorCode.ACTION_NOT_AVAILABLE, field=scope_field)


def _can_manage_role(db: Session, actor: Actor, target: Role) -> bool:
    if target.level >= actor.level:
        return False
    if actor.is_super_admin:
        return True
    return target.id in repository.active_delegation_target_ids(db, actor.role_id)


def _delegated(db: Session, actor: Actor, target: Role, menu_id: uuid.UUID, scope: Scope) -> bool:
    return actor.is_super_admin or repository.active_delegation_exists(
        db,
        grantee_role_id=actor.role_id,
        target_role_id=target.id,
        menu_id=menu_id,
        scope=scope.value,
    )


# ---- 역할 목록·역할별 권한 ----


def list_roles(db: Session, member: Member) -> list[RoleSummary]:
    actor = Actor.of(member)
    return [
        RoleSummary(
            role=api_role(role.role_code),
            name=role.name,
            manageable=_can_manage_role(db, actor, role),
        )
        for role in members_repository.list_roles(db)
    ]


def role_permissions(db: Session, member: Member, role_value: str) -> RolePermissionsResponse:
    actor = Actor.of(member)
    target = _get_role(db, role_value)
    area = area_of_role(target.role_code)
    menus = [menu for menu in repository.list_menus(db) if menu.area == area.value]
    granted = repository.granted_menu_ids(db, target.id)
    actions = repository.granted_actions(db, target.id)
    lower = target.level < actor.level
    if not lower:
        delegated: set[tuple[uuid.UUID, str]] = set()
    elif actor.is_super_admin:
        delegated = {(m.id, s.value) for m in menus for s in Scope}
    else:
        delegated = repository.active_delegation_scopes(db, actor.role_id, target.id)

    def editable(menu: Menu, scope: Scope) -> bool:
        return lower and not menu.is_fixed and (menu.id, scope.value) in delegated

    def node(menu: Menu, children: list[RoleMenuPermission]) -> RoleMenuPermission:
        if menu.is_parent:
            access = None
            cells: list[ActionCell] = []
        else:
            access = PermissionCell(
                granted=menu.is_fixed or menu.id in granted,
                editable=editable(menu, Scope.ACCESS),
            )
            given = actions.get(menu.id, set())
            cells = [
                ActionCell(
                    action=action,
                    granted=action.value in given,
                    editable=editable(menu, Scope.of(action)),
                )
                for action in menu.actions
            ]
        return RoleMenuPermission(
            key=menu.key,
            name=menu.name,
            path=menu.path,
            is_active=menu.is_active,
            is_fixed=menu.is_fixed,
            access=access,
            actions=cells,
            children=children,
        )

    grouped = _children_by_parent(menus)
    tree = [
        node(parent, [node(child, []) for child in grouped.get(parent.id, [])])
        for parent in grouped.get(None, [])
    ]
    return RolePermissionsResponse(
        role=api_role(target.role_code),
        name=target.name,
        area=ApiMenuArea.of(area.value),
        manageable=_can_manage_role(db, actor, target),
        menus=tree,
    )


# ---- 권한 부여·회수 ----


def _history(
    *,
    kind: HistoryKind,
    actor_id: uuid.UUID,
    now: datetime,
    role_id: uuid.UUID | None = None,
    target_role_id: uuid.UUID | None = None,
    menu_id: uuid.UUID | None = None,
    scope: Scope | None = None,
    granted: bool | None = None,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
) -> PermissionHistory:
    return PermissionHistory(
        kind=kind.value,
        actor_member_id=actor_id,
        changed_at=now,
        role_id=role_id,
        target_role_id=target_role_id,
        menu_id=menu_id,
        scope=scope.value if scope is not None else None,
        granted=granted,
        before_value=_dump(before),
        after_value=_dump(after),
    )


def _dump(values: dict[str, Any] | None) -> str | None:
    return None if values is None else json.dumps(values, ensure_ascii=False)


def _load(value: str | None) -> dict[str, Any] | None:
    return None if value is None else json.loads(value)


def _run_write[T](db: Session, label: str, write: Callable[[], T]) -> T:
    """검사용 조회 트랜잭션을 끝내고, 새 트랜잭션에서 `write`(첫 문장이 잠금 읽기)를 실행한다."""
    db.rollback()
    return retry_on_conflict(db, write, label=label, should_retry=is_write_conflict)


def change_permission(
    db: Session,
    member: Member,
    *,
    role_value: str,
    menu_key: str,
    scope: Scope,
    granted: bool,
    now: datetime,
) -> PermissionChangeResponse:
    """대상 역할의 메뉴 접근권(`scope=access`) 또는 기능 실행권 하나를 부여·회수한다."""
    actor = Actor.of(member)
    target = _get_role(db, role_value)
    menu = _get_menu(db, menu_key)
    if target.level >= actor.level:
        raise ForbiddenError("자기보다 낮은 역할의 권한만 바꿀 수 있습니다.")
    _check_assignable(menu, target, scope, menu_field=None, scope_field=None)
    if not _delegated(db, actor, target, menu.id, scope):
        raise ForbiddenError("위임받은 범위 밖의 권한입니다.")

    role_id, menu_id, target_code = target.id, menu.id, target.role_code

    def write() -> bool:
        action = scope.action
        row: RoleMenuAccess | RoleMenuAction | None
        if action is None:
            row = repository.get_access(db, role_id, menu_id, for_update=True)
        else:
            row = repository.get_action(db, role_id, menu_id, action.value, for_update=True)
        if row is not None and row.granted == granted:
            db.rollback()  # 잠금만 푼다
            return False
        if row is None and not granted:
            db.rollback()  # 행이 없으면 이미 회수 상태
            return False
        if row is None:
            if action is None:
                row = RoleMenuAccess(role_id=role_id, menu_id=menu_id, granted=granted)
            else:
                row = RoleMenuAction(
                    role_id=role_id, menu_id=menu_id, action=action.value, granted=granted
                )
            repository.add(db, row)
        row.granted = granted
        row.updated_at = now
        repository.add_history(
            db,
            _history(
                kind=HistoryKind.PERMISSION,
                actor_id=actor.member_id,
                now=now,
                role_id=role_id,
                menu_id=menu_id,
                scope=scope,
                granted=granted,
                before={"granted": not granted},
                after={"granted": granted},
            ),
        )
        db.commit()
        return True

    changed = _run_write(db, "권한 변경", write)
    if changed:
        logger.info(
            "권한 변경: actor=%s role=%s menu=%s scope=%s granted=%s",
            actor.member_id,
            target_code,
            menu_key,
            scope,
            granted,
        )
    return PermissionChangeResponse(
        role=api_role(target_code),
        menu_key=menu_key,
        scope=scope,
        granted=granted,
        changed=changed,
    )


# ---- 메뉴 설정(최고관리자) ----


def _admin_node(menu: Menu, children: list[AdminMenuNode]) -> AdminMenuNode:
    return AdminMenuNode(
        key=menu.key,
        name=menu.name,
        path=menu.path,
        area=ApiMenuArea.of(menu.area),
        sort_order=menu.sort_order,
        is_active=menu.is_active,
        is_fixed=menu.is_fixed,
        available_actions=list(menu.actions),
        children=children,
    )


_AREA_ORDER = {MenuArea.USER.value: 0, MenuArea.ADMIN.value: 1}


def menu_tree(db: Session) -> list[AdminMenuNode]:
    grouped = _children_by_parent(repository.list_menus(db))
    parents = sorted(grouped.get(None, []), key=lambda menu: _AREA_ORDER.get(menu.area, 2))
    return [
        _admin_node(parent, [_admin_node(child, []) for child in grouped.get(parent.id, [])])
        for parent in parents
    ]


def _menu_node(db: Session, menu: Menu) -> AdminMenuNode:
    children = [m for m in repository.list_menus(db) if m.parent_id == menu.id]
    return _admin_node(menu, [_admin_node(child, []) for child in children])


def update_menu(
    db: Session, member: Member, menu_key: str, body: UpdateMenuRequest, now: datetime
) -> AdminMenuNode:
    """보낸 항목(이름·순서·활성)만 바꾸고 이력 1건을 남긴다. 같은 값이면 이력 없음."""
    actor_id = member.id
    menu = _get_menu(db, menu_key)
    sent = body.model_fields_set
    if "is_active" in sent and body.is_active is False and menu.is_fixed:
        raise BadRequestError(code=ErrorCode.MENU_FIXED, field="is_active")
    menu_id = menu.id

    def write() -> None:
        locked = repository.get_menu_by_key(db, menu_key, for_update=True)
        if locked is None:  # 메뉴는 지우지 않지만 방어적으로
            raise NotFoundError("메뉴를 찾을 수 없습니다.")
        before: dict[str, Any] = {}
        after: dict[str, Any] = {}
        for name in ("name", "sort_order", "is_active"):
            if name not in sent:
                continue
            new = getattr(body, name)
            old = getattr(locked, name)
            if name == "is_active":
                old = bool(old)
            if new != old:
                before[name], after[name] = old, new
                setattr(locked, name, new)
        if not after:
            db.rollback()
            return
        repository.add_history(
            db,
            _history(
                kind=HistoryKind.MENU,
                actor_id=actor_id,
                now=now,
                menu_id=menu_id,
                before=before,
                after=after,
            ),
        )
        db.commit()
        logger.info("메뉴 설정 변경: actor=%s menu=%s fields=%s", actor_id, menu_key, list(after))

    _run_write(db, "메뉴 설정 변경", write)
    updated = _get_menu(db, menu_key)
    return _menu_node(db, updated)


# ---- 위임 ----


def _delegation_item(row: repository.DelegationRow) -> DelegationItem:
    delegation = row.delegation
    return DelegationItem(
        id=delegation.id,
        grantee_role=api_role(RoleCode(row.grantee_code)),
        target_role=api_role(RoleCode(row.target_code)),
        menu_key=row.menu_key,
        menu_name=row.menu_name,
        scope=Scope(delegation.scope),
        is_active=delegation.is_active,
        changed_by_login_id=row.changed_by_login_id,
        changed_by_display_name=row.changed_by_display_name,
        changed_at=delegation.changed_at,
    )


def search_delegations(db: Session, request: DelegationSearchRequest) -> Page[DelegationItem]:
    rows, total = repository.search_delegations(
        db,
        grantee_code=role_code_of(request.grantee_role).value if request.grantee_role else None,
        target_code=role_code_of(request.target_role).value if request.target_role else None,
        menu_key=request.menu_key,
        is_active=request.is_active,
        offset=request.offset,
        limit=request.limit,
    )
    return Page[DelegationItem].of(
        [_delegation_item(row) for row in rows], total=total, request=request
    )


def _require_delegator(actor: Actor) -> None:
    """위임을 만들거나 바꿀 수 있는 역할(최고관리자·중간관리자). 일반 관리자 이하는 403."""
    if actor.role_code not in (RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN):
        raise ForbiddenError("위임을 만들거나 바꿀 권한이 없습니다.")


def _check_grantee_lower(actor: Actor, grantee: Role) -> None:
    """위임받는 역할은 요청자보다 낮아야 한다(동급·상위는 403)."""
    if grantee.level >= actor.level:
        raise ForbiddenError("자기보다 낮은 역할에만 위임할 수 있습니다.")


def _check_delegated(
    db: Session, actor: Actor, target: Role, menu_id: uuid.UUID, scope: Scope
) -> None:
    """최고관리자가 아니면 자기 역할의 유효한 위임 범위(같은 대상 역할·메뉴·범위) 안이어야 한다."""
    if not _delegated(db, actor, target, menu_id, scope):
        raise ForbiddenError("위임받은 범위 밖은 위임할 수 없습니다.")


def _get_role_by_id(db: Session, role_id: uuid.UUID) -> Role:
    role = members_repository.get_role_by_id(db, role_id)
    if role is None:
        raise NotFoundError("역할을 찾을 수 없습니다.")
    return role


def _check_delegation_shape(grantee: Role, target: Role) -> None:
    if grantee.role_code is RoleCode.USER:
        raise BadRequestError(code=ErrorCode.INVALID_DELEGATION, field="grantee_role")
    if target.level >= grantee.level:
        raise BadRequestError(code=ErrorCode.INVALID_DELEGATION, field="target_role")


def _duplicate_delegation() -> ConflictError:
    return ConflictError(code=ErrorCode.DUPLICATE_DELEGATION)


DELEGATION_UNIQUE_CONSTRAINT = "uq_delegation_grantee_role_id_target_role_id_menu_id_scope"


def create_delegation(
    db: Session, member: Member, body: CreateDelegationRequest, now: datetime
) -> DelegationItem:
    """위임을 만든다(유효 상태). 같은 (위임받는 역할, 대상 역할, 메뉴, 범위)는 409."""
    actor = Actor.of(member)
    _require_delegator(actor)
    menu = _get_menu(db, body.menu_key, field="menu_key")
    grantee = _get_role(db, body.grantee_role)
    target = _get_role(db, body.target_role)
    _check_grantee_lower(actor, grantee)
    _check_delegation_shape(grantee, target)
    _check_assignable(menu, target, body.scope, menu_field="menu_key", scope_field="scope")
    _check_delegated(db, actor, target, menu.id, body.scope)
    grantee_id, target_id, menu_id = grantee.id, target.id, menu.id
    key = {
        "grantee_role_id": grantee_id,
        "target_role_id": target_id,
        "menu_id": menu_id,
        "scope": body.scope.value,
    }
    if repository.find_delegation(db, **key) is not None:
        raise _duplicate_delegation()

    delegation = Delegation(
        **key, is_active=True, changed_by_member_id=actor.member_id, changed_at=now
    )
    repository.add(db, delegation)
    repository.add_history(
        db,
        _history(
            kind=HistoryKind.DELEGATION,
            actor_id=actor.member_id,
            now=now,
            role_id=grantee_id,
            target_role_id=target_id,
            menu_id=menu_id,
            scope=body.scope,
            granted=True,
            before=None,
            after={"is_active": True},
        ),
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        if DELEGATION_UNIQUE_CONSTRAINT not in str(exc.orig):
            raise
        # 같은 위임을 동시에 만든 다른 요청이 먼저 커밋했다.
        raise _duplicate_delegation() from None
    logger.info("위임 생성: actor=%s delegation=%s", actor.member_id, delegation.id)
    return _delegation_item_by_id(db, delegation.id)


def _delegation_item_by_id(db: Session, delegation_id: uuid.UUID) -> DelegationItem:
    row = repository.get_delegation_row(db, delegation_id)
    if row is None:
        raise NotFoundError("위임을 찾을 수 없습니다.")
    return _delegation_item(row)


def update_delegation(
    db: Session, member: Member, delegation_id: uuid.UUID, is_active: bool, now: datetime
) -> DelegationItem:
    """위임 유효 여부를 켜고 끈다. 끈 뒤에도 그 위임으로 이미 바꾼 권한은 그대로다(K4)."""
    actor = Actor.of(member)
    _require_delegator(actor)
    delegation = repository.get_delegation(db, delegation_id)
    if delegation is None:
        raise NotFoundError("위임을 찾을 수 없습니다.")
    grantee = _get_role_by_id(db, delegation.grantee_role_id)
    target = _get_role_by_id(db, delegation.target_role_id)
    _check_grantee_lower(actor, grantee)
    _check_delegated(db, actor, target, delegation.menu_id, Scope(delegation.scope))

    def write() -> None:
        locked = repository.get_delegation(db, delegation_id, for_update=True)
        if locked is None:
            raise NotFoundError("위임을 찾을 수 없습니다.")
        if bool(locked.is_active) == is_active:
            db.rollback()
            return
        locked.is_active = is_active
        locked.changed_by_member_id = actor.member_id
        locked.changed_at = now
        repository.add_history(
            db,
            _history(
                kind=HistoryKind.DELEGATION,
                actor_id=actor.member_id,
                now=now,
                role_id=locked.grantee_role_id,
                target_role_id=locked.target_role_id,
                menu_id=locked.menu_id,
                scope=Scope(locked.scope),
                granted=is_active,
                before={"is_active": not is_active},
                after={"is_active": is_active},
            ),
        )
        db.commit()
        logger.info(
            "위임 변경: actor=%s delegation=%s is_active=%s",
            actor.member_id,
            delegation_id,
            is_active,
        )

    _run_write(db, "위임 변경", write)
    return _delegation_item_by_id(db, delegation_id)


# ---- 권한 이력 ----


def _api_role_or_none(code: str | None) -> ApiRole | None:
    return api_role(RoleCode(code)) if code is not None else None


def search_history(db: Session, request: HistorySearchRequest) -> Page[PermissionHistoryItem]:
    rows, total = repository.search_history(
        db,
        role_code=role_code_of(request.role).value if request.role else None,
        menu_key=request.menu_key,
        kind=request.kind.value if request.kind else None,
        changed_from=request.changed_from,
        changed_to=request.changed_to,
        offset=request.offset,
        limit=request.limit,
    )
    items = [
        PermissionHistoryItem(
            id=row.history.id,
            kind=HistoryKind(row.history.kind),
            role=_api_role_or_none(row.role_code),
            target_role=_api_role_or_none(row.target_role_code),
            menu_key=row.menu_key,
            menu_name=row.menu_name,
            scope=Scope(row.history.scope) if row.history.scope is not None else None,
            granted=row.history.granted,
            before=_load(row.history.before_value),
            after=_load(row.history.after_value),
            changed_by_login_id=row.actor_login_id,
            changed_by_display_name=row.actor_display_name,
            changed_at=row.history.changed_at,
        )
        for row in rows
    ]
    return Page[PermissionHistoryItem].of(items, total=total, request=request)
