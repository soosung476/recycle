"""메뉴·권한·위임·권한 이력 저장소.

권한 검사와 메뉴 조회는 매 요청 DB에서 읽는다(K10). ORM 객체를 돌려주는 조회는 `populate_existing`
으로 같은 세션에 올라온 객체도 DB 최신 값으로 덮어쓰고, 권한 검사는 열 값만 읽는다(식별자 맵을
거치지 않음).
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import Select, and_, func, select
from sqlalchemy.orm import Session, aliased

from app.members.models import Member, Role
from app.permissions.models import (
    Delegation,
    Menu,
    PermissionHistory,
    RoleMenuAccess,
    RoleMenuAction,
)

# ---- 메뉴 ----


def list_menus(db: Session) -> list[Menu]:
    """모든 메뉴(정렬 순서, 같으면 만든 순서)."""
    query = (
        select(Menu).order_by(Menu.sort_order, Menu.id).execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def get_menu_by_key(db: Session, key: str, *, for_update: bool = False) -> Menu | None:
    query = select(Menu).where(Menu.key == key).execution_options(populate_existing=True)
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


def add_menu(db: Session, menu: Menu) -> None:
    db.add(menu)


# ---- 권한 검사(열 값만 읽음) ----


@dataclass(frozen=True)
class PermissionRow:
    area: str
    is_active: bool
    is_fixed: bool
    available_actions: str
    has_parent: bool
    parent_active: bool | None
    access_granted: bool | None
    action_granted: bool | None


def find_permission_row(
    db: Session, role_id: uuid.UUID, menu_key: str, action: str | None
) -> PermissionRow | None:
    """메뉴·상위 메뉴 활성 여부와 역할의 접근권·실행권을 한 번에 읽는다."""
    parent = aliased(Menu)
    access = aliased(RoleMenuAccess)
    granted_action = aliased(RoleMenuAction)
    query = (
        select(
            Menu.area,
            Menu.is_active,
            Menu.is_fixed,
            Menu.available_actions,
            Menu.parent_id,
            parent.is_active,
            access.granted,
            granted_action.granted,
        )
        .outerjoin(parent, Menu.parent_id == parent.id)
        .outerjoin(access, and_(access.menu_id == Menu.id, access.role_id == role_id))
        .outerjoin(
            granted_action,
            and_(
                granted_action.menu_id == Menu.id,
                granted_action.role_id == role_id,
                granted_action.action == (action or ""),
            ),
        )
        .where(Menu.key == menu_key)
    )
    row = db.execute(query).one_or_none()
    if row is None:
        return None
    area, is_active, is_fixed, actions, parent_id, parent_active, access_ok, action_ok = row
    return PermissionRow(
        area=area,
        is_active=bool(is_active),
        is_fixed=bool(is_fixed),
        available_actions=actions,
        has_parent=parent_id is not None,
        parent_active=None if parent_active is None else bool(parent_active),
        access_granted=None if access_ok is None else bool(access_ok),
        action_granted=None if action_ok is None else bool(action_ok),
    )


# ---- 역할 권한 ----


def granted_menu_ids(db: Session, role_id: uuid.UUID) -> set[uuid.UUID]:
    query = select(RoleMenuAccess.menu_id).where(
        RoleMenuAccess.role_id == role_id, RoleMenuAccess.granted.is_(True)
    )
    return set(db.scalars(query))


def granted_actions(db: Session, role_id: uuid.UUID) -> dict[uuid.UUID, set[str]]:
    query = select(RoleMenuAction.menu_id, RoleMenuAction.action).where(
        RoleMenuAction.role_id == role_id, RoleMenuAction.granted.is_(True)
    )
    result: dict[uuid.UUID, set[str]] = {}
    for menu_id, action in db.execute(query):
        result.setdefault(menu_id, set()).add(action)
    return result


def get_access(
    db: Session, role_id: uuid.UUID, menu_id: uuid.UUID, *, for_update: bool = False
) -> RoleMenuAccess | None:
    query = (
        select(RoleMenuAccess)
        .where(RoleMenuAccess.role_id == role_id, RoleMenuAccess.menu_id == menu_id)
        .execution_options(populate_existing=True)
    )
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


def get_action(
    db: Session,
    role_id: uuid.UUID,
    menu_id: uuid.UUID,
    action: str,
    *,
    for_update: bool = False,
) -> RoleMenuAction | None:
    query = (
        select(RoleMenuAction)
        .where(
            RoleMenuAction.role_id == role_id,
            RoleMenuAction.menu_id == menu_id,
            RoleMenuAction.action == action,
        )
        .execution_options(populate_existing=True)
    )
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


def access_keys(db: Session) -> set[tuple[uuid.UUID, uuid.UUID]]:
    """이미 있는 (역할, 메뉴) 접근권 행(부여·회수 모두)."""
    return {(r, m) for r, m in db.execute(select(RoleMenuAccess.role_id, RoleMenuAccess.menu_id))}


def action_keys(db: Session) -> set[tuple[uuid.UUID, uuid.UUID, str]]:
    """이미 있는 (역할, 메뉴, 기능) 실행권 행(부여·회수 모두)."""
    query = select(RoleMenuAction.role_id, RoleMenuAction.menu_id, RoleMenuAction.action)
    return {(r, m, a) for r, m, a in db.execute(query)}


def add(db: Session, row: Any) -> None:
    db.add(row)


# ---- 위임 ----


def active_delegation_exists(
    db: Session,
    *,
    grantee_role_id: uuid.UUID,
    target_role_id: uuid.UUID,
    menu_id: uuid.UUID,
    scope: str,
) -> bool:
    query = select(Delegation.id).where(
        Delegation.grantee_role_id == grantee_role_id,
        Delegation.target_role_id == target_role_id,
        Delegation.menu_id == menu_id,
        Delegation.scope == scope,
        Delegation.is_active.is_(True),
    )
    return db.scalar(query.limit(1)) is not None


def active_delegation_scopes(
    db: Session, grantee_role_id: uuid.UUID, target_role_id: uuid.UUID
) -> set[tuple[uuid.UUID, str]]:
    """위임받는 역할이 대상 역할에 대해 바꿀 수 있는 (메뉴, 범위)."""
    query = select(Delegation.menu_id, Delegation.scope).where(
        Delegation.grantee_role_id == grantee_role_id,
        Delegation.target_role_id == target_role_id,
        Delegation.is_active.is_(True),
    )
    return {(menu_id, scope) for menu_id, scope in db.execute(query)}


def active_delegation_target_ids(db: Session, grantee_role_id: uuid.UUID) -> set[uuid.UUID]:
    query = select(Delegation.target_role_id).where(
        Delegation.grantee_role_id == grantee_role_id, Delegation.is_active.is_(True)
    )
    return set(db.scalars(query))


def delegation_keys(db: Session) -> set[tuple[uuid.UUID, uuid.UUID, uuid.UUID, str]]:
    query = select(
        Delegation.grantee_role_id, Delegation.target_role_id, Delegation.menu_id, Delegation.scope
    )
    return {(g, t, m, s) for g, t, m, s in db.execute(query)}


def find_delegation(
    db: Session,
    *,
    grantee_role_id: uuid.UUID,
    target_role_id: uuid.UUID,
    menu_id: uuid.UUID,
    scope: str,
) -> Delegation | None:
    query = select(Delegation).where(
        Delegation.grantee_role_id == grantee_role_id,
        Delegation.target_role_id == target_role_id,
        Delegation.menu_id == menu_id,
        Delegation.scope == scope,
    )
    return db.scalar(query.execution_options(populate_existing=True))


def get_delegation(
    db: Session, delegation_id: uuid.UUID, *, for_update: bool = False
) -> Delegation | None:
    query = (
        select(Delegation)
        .where(Delegation.id == delegation_id)
        .execution_options(populate_existing=True)
    )
    if for_update:
        query = query.with_for_update()
    return db.scalar(query)


@dataclass(frozen=True)
class DelegationRow:
    delegation: Delegation
    grantee_code: str
    target_code: str
    menu_key: str
    menu_name: str
    changed_by_login_id: str | None
    changed_by_display_name: str | None


def _delegation_rows_query() -> tuple[Select[Any], Any, Any]:
    grantee = aliased(Role)
    target = aliased(Role)
    query = (
        select(
            Delegation,
            grantee.code,
            target.code,
            Menu.key,
            Menu.name,
            Member.login_id,
            Member.display_name,
        )
        .join(grantee, Delegation.grantee_role_id == grantee.id)
        .join(target, Delegation.target_role_id == target.id)
        .join(Menu, Delegation.menu_id == Menu.id)
        .outerjoin(Member, Delegation.changed_by_member_id == Member.id)
    )
    return query, grantee, target


def _to_delegation_rows(rows: Sequence[Any]) -> list[DelegationRow]:
    return [DelegationRow(*row) for row in rows]


def get_delegation_row(db: Session, delegation_id: uuid.UUID) -> DelegationRow | None:
    query, _, _ = _delegation_rows_query()
    query = query.where(Delegation.id == delegation_id).execution_options(populate_existing=True)
    rows = _to_delegation_rows(db.execute(query).all())
    return rows[0] if rows else None


def search_delegations(
    db: Session,
    *,
    grantee_code: str | None,
    target_code: str | None,
    menu_key: str | None,
    is_active: bool | None,
    offset: int,
    limit: int,
) -> tuple[list[DelegationRow], int]:
    query, grantee, target = _delegation_rows_query()
    conditions = []
    if grantee_code is not None:
        conditions.append(grantee.code == grantee_code)
    if target_code is not None:
        conditions.append(target.code == target_code)
    if menu_key is not None:
        conditions.append(Menu.key == menu_key)
    if is_active is not None:
        conditions.append(Delegation.is_active.is_(is_active))
    filtered = query.where(*conditions)
    total = db.scalar(select(func.count()).select_from(filtered.subquery())) or 0
    page = (
        filtered.order_by(grantee.level.desc(), target.level.desc(), Delegation.id)
        .offset(offset)
        .limit(limit)
        .execution_options(populate_existing=True)
    )
    return _to_delegation_rows(db.execute(page).all()), int(total)


# ---- 권한 이력 ----


def add_history(db: Session, history: PermissionHistory) -> PermissionHistory:
    db.add(history)
    return history


@dataclass(frozen=True)
class HistoryRow:
    history: PermissionHistory
    role_code: str | None
    target_role_code: str | None
    menu_key: str | None
    menu_name: str | None
    actor_login_id: str | None
    actor_display_name: str | None


def search_history(
    db: Session,
    *,
    role_code: str | None,
    menu_key: str | None,
    kind: str | None,
    changed_from: datetime | None,
    changed_to: datetime | None,
    offset: int,
    limit: int,
) -> tuple[list[HistoryRow], int]:
    role = aliased(Role)
    target = aliased(Role)
    query = (
        select(
            PermissionHistory,
            role.code,
            target.code,
            Menu.key,
            Menu.name,
            Member.login_id,
            Member.display_name,
        )
        .outerjoin(role, PermissionHistory.role_id == role.id)
        .outerjoin(target, PermissionHistory.target_role_id == target.id)
        .outerjoin(Menu, PermissionHistory.menu_id == Menu.id)
        .outerjoin(Member, PermissionHistory.actor_member_id == Member.id)
    )
    conditions = []
    if role_code is not None:
        conditions.append(role.code == role_code)
    if menu_key is not None:
        conditions.append(Menu.key == menu_key)
    if kind is not None:
        conditions.append(PermissionHistory.kind == kind)
    if changed_from is not None:
        conditions.append(PermissionHistory.changed_at >= changed_from)
    if changed_to is not None:
        conditions.append(PermissionHistory.changed_at < changed_to)
    filtered = query.where(*conditions)
    total = db.scalar(select(func.count()).select_from(filtered.subquery())) or 0
    page = (
        filtered.order_by(PermissionHistory.changed_at.desc(), PermissionHistory.id.desc())
        .offset(offset)
        .limit(limit)
        .execution_options(populate_existing=True)
    )
    return [HistoryRow(*row) for row in db.execute(page).all()], int(total)
