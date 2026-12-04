"""권한·메뉴 테스트 공통 도구: 시드, 역할별 로그인, API 호출, DB 상태 조회."""

from typing import Any

import httpx
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.kst import now_kst
from app.members.constants import RoleCode
from app.members.models import Role
from app.members.service import seed_roles
from app.permissions import service as permissions_service
from app.permissions.models import (
    Delegation,
    Menu,
    PermissionHistory,
    RoleMenuAccess,
    RoleMenuAction,
)
from tests.auth_support import Tokens, login, make_member, send

MY_PERMISSIONS = "/api/v1/auth/permissions"
ADMIN_PERMISSIONS = "/api/v1/admin/permissions"
ADMIN_MENUS = "/api/v1/admin/menus"
DELEGATIONS = f"{ADMIN_PERMISSIONS}/delegations"
HISTORY_SEARCH = f"{ADMIN_PERMISSIONS}/history/search"

LOGIN_IDS = {
    RoleCode.SUPER_ADMIN: "root01",
    RoleCode.MIDDLE_ADMIN: "mid01",
    RoleCode.ADMIN: "admin01",
    RoleCode.USER: "user01",
}
DISPLAY_NAMES = {
    RoleCode.SUPER_ADMIN: "최고",
    RoleCode.MIDDLE_ADMIN: "중간",
    RoleCode.ADMIN: "일반",
    RoleCode.USER: "사용자",
}
FORBIDDEN = {"code": "FORBIDDEN", "message": "권한이 없습니다."}


def seed_all(db: Session) -> None:
    """앱 시드 단계와 같은 순서로 역할·메뉴·기본 권한·기본 위임을 넣고 커밋한다."""
    seed_roles(db)
    permissions_service.seed_menus(db)
    permissions_service.seed_default_permissions(db, now_kst())
    permissions_service.seed_default_delegations(db, now_kst())
    db.commit()


def login_as(
    client: TestClient, db: Session, role: RoleCode, *, login_id: str | None = None
) -> Tokens:
    """그 역할의 회원을 만들고 맞는 로그인 영역으로 로그인한다(`seeded` 필요)."""
    member_login = login_id or LOGIN_IDS[role]
    make_member(db, member_login, role=role, display_name=DISPLAY_NAMES[role])
    return login(client, member_login, admin=role is not RoleCode.USER)


def call(
    client: TestClient, tokens: Tokens | None, method: str, url: str, **kwargs: Any
) -> httpx.Response:
    """브라우저처럼 액세스 쿠키만 보낸다(None이면 쿠키 없이)."""
    cookies = tokens.cookies(refresh=False) if tokens is not None else None
    return send(client, method, url, cookies=cookies, **kwargs)


def access_url(role: str, menu_key: str) -> str:
    return f"{ADMIN_PERMISSIONS}/roles/{role}/menus/{menu_key}/access"


def action_url(role: str, menu_key: str, action: str) -> str:
    return f"{ADMIN_PERMISSIONS}/roles/{role}/menus/{menu_key}/actions/{action}"


def put_access(
    client: TestClient, tokens: Tokens, role: str, menu_key: str, granted: bool
) -> httpx.Response:
    return call(client, tokens, "PUT", access_url(role, menu_key), json={"granted": granted})


def put_action(
    client: TestClient, tokens: Tokens, role: str, menu_key: str, action: str, granted: bool
) -> httpx.Response:
    url = action_url(role, menu_key, action)
    return call(client, tokens, "PUT", url, json={"granted": granted})


def patch_menu(client: TestClient, tokens: Tokens, menu_key: str, **body: Any) -> httpx.Response:
    return call(client, tokens, "PATCH", f"{ADMIN_MENUS}/{menu_key}", json=body)


def my_menus(client: TestClient, tokens: Tokens) -> list[dict[str, Any]]:
    response = call(client, tokens, "GET", MY_PERMISSIONS)
    assert response.status_code == 200, response.text
    return response.json()["menus"]


def leaf_actions(menus: list[dict[str, Any]]) -> dict[str, list[str]]:
    """내 메뉴 트리 -> {하위 메뉴 키: actions}."""
    return {child["key"]: child["actions"] for parent in menus for child in parent["children"]}


def parent_keys(menus: list[dict[str, Any]]) -> list[str]:
    return [parent["key"] for parent in menus]


# ---- DB 상태 ----


def _role_id(db: Session, code: RoleCode) -> Any:
    return db.scalar(select(Role.id).where(Role.code == code.value))


def _menu_id(db: Session, key: str) -> Any:
    return db.scalar(select(Menu.id).where(Menu.key == key))


def access_state(db: Session, code: RoleCode, menu_key: str) -> bool | None:
    """접근권 행의 `granted`(행이 없으면 None). 매번 DB에서 읽는다."""
    query = select(RoleMenuAccess.granted).where(
        RoleMenuAccess.role_id == _role_id(db, code),
        RoleMenuAccess.menu_id == _menu_id(db, menu_key),
    )
    value = db.scalar(query)
    return None if value is None else bool(value)


def action_state(db: Session, code: RoleCode, menu_key: str, action: str) -> bool | None:
    query = select(RoleMenuAction.granted).where(
        RoleMenuAction.role_id == _role_id(db, code),
        RoleMenuAction.menu_id == _menu_id(db, menu_key),
        RoleMenuAction.action == action,
    )
    value = db.scalar(query)
    return None if value is None else bool(value)


def permission_snapshot(db: Session) -> tuple[Any, ...]:
    """권한·위임·메뉴·이력 전체 상태(거부된 요청 뒤 아무것도 바뀌지 않았는지 비교용)."""
    access = db.execute(
        select(RoleMenuAccess.role_id, RoleMenuAccess.menu_id, RoleMenuAccess.granted).order_by(
            RoleMenuAccess.id
        )
    ).all()
    actions = db.execute(
        select(
            RoleMenuAction.role_id,
            RoleMenuAction.menu_id,
            RoleMenuAction.action,
            RoleMenuAction.granted,
        ).order_by(RoleMenuAction.id)
    ).all()
    delegations = db.execute(
        select(Delegation.id, Delegation.is_active, Delegation.changed_by_member_id).order_by(
            Delegation.id
        )
    ).all()
    menus = db.execute(
        select(Menu.key, Menu.name, Menu.sort_order, Menu.is_active).order_by(Menu.id)
    ).all()
    return tuple(access), tuple(actions), tuple(delegations), tuple(menus), history_count(db)


def history_count(db: Session) -> int:
    return int(db.scalar(select(func.count()).select_from(PermissionHistory)) or 0)


def histories(db: Session) -> list[PermissionHistory]:
    query = (
        select(PermissionHistory)
        .order_by(PermissionHistory.id)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def row_counts(db: Session) -> dict[str, int]:
    return {
        model.__tablename__: int(db.scalar(select(func.count()).select_from(model)) or 0)
        for model in (Menu, RoleMenuAccess, RoleMenuAction, Delegation)
    }
