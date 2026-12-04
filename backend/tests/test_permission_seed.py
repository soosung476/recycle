"""메뉴·기본 권한·기본 위임 시드와 테이블 제약(스토리 ③ AC-1).

기대값은 명세(R-3·R-5)를 그대로 옮긴 리터럴이다(앱의 카탈로그에서 만들지 않음).
"""

import io
from contextlib import nullcontext
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from app.cli import Console, main
from app.core.kst import now_kst
from app.members.constants import RoleCode
from app.members.models import Role
from app.permissions import service as permissions_service
from app.permissions.models import (
    Delegation,
    Menu,
    RoleMenuAccess,
    RoleMenuAction,
)
from tests.auth_support import FakeClock
from tests.permission_support import (
    DELEGATIONS,
    access_state,
    action_state,
    call,
    login_as,
    patch_menu,
    put_access,
    put_action,
    row_counts,
)

# (키, 이름, 경로, 상위 키, 영역, 순서, 사용 가능한 기능, 고정 여부) — R-3·R-4
EXPECTED_MENUS: list[tuple[Any, ...]] = [
    ("user_analysis", "분석", None, None, "USER", 1, "", False),
    ("dashboard", "대시보드", "/dashboard", "user_analysis", "USER", 1, "read", False),
    ("bins", "수거함", "/bins", "user_analysis", "USER", 2, "read,create", False),
    ("user_account", "내 계정", None, None, "USER", 2, "", True),
    ("my_profile", "내 정보", "/me", "user_account", "USER", 1, "", True),
    ("my_password", "비밀번호 변경", "/me/password", "user_account", "USER", 2, "", True),
    ("admin_analysis", "분석", None, None, "ADMIN", 1, "", False),
    (
        "admin_dashboard",
        "대시보드",
        "/admin/dashboard",
        "admin_analysis",
        "ADMIN",
        1,
        "read",
        False,
    ),
    ("admin_bins", "수거함", "/admin/bins", "admin_analysis", "ADMIN", 2, "read", False),
    ("admin_operations", "운영", None, None, "ADMIN", 2, "", False),
    (
        "admin_requests",
        "조치 요청 관리",
        "/admin/requests",
        "admin_operations",
        "ADMIN",
        1,
        "read,status",
        False,
    ),
    (
        "admin_results",
        "전처리 결과 관리",
        "/admin/results",
        "admin_operations",
        "ADMIN",
        2,
        "read,apply,download",
        False,
    ),
    (
        "admin_raw_data",
        "별도 데이터 관리",
        "/admin/raw-data",
        "admin_operations",
        "ADMIN",
        3,
        "read",
        False,
    ),
    ("admin_system", "시스템", None, None, "ADMIN", 3, "", False),
    (
        "admin_members",
        "회원 관리",
        "/admin/members",
        "admin_system",
        "ADMIN",
        1,
        "read,create,update,delete,status",
        False,
    ),
    (
        "admin_permissions",
        "권한·메뉴 관리",
        "/admin/permissions",
        "admin_system",
        "ADMIN",
        2,
        "read,update",
        False,
    ),
    ("admin_account", "내 계정", None, None, "ADMIN", 4, "", True),
    ("admin_my_profile", "내 정보", "/admin/me", "admin_account", "ADMIN", 1, "", True),
    (
        "admin_my_password",
        "비밀번호 변경",
        "/admin/me/password",
        "admin_account",
        "ADMIN",
        2,
        "",
        True,
    ),
]

# 기본 권한표(R-5): 역할 -> {접근권 있는 메뉴: 실행권}
_MID = {
    "admin_dashboard": {"read"},
    "admin_bins": {"read"},
    "admin_requests": {"read", "status"},
    "admin_results": {"read", "apply", "download"},
    "admin_raw_data": {"read"},
    "admin_members": {"read", "create", "update", "status"},
    "admin_permissions": {"read", "update"},
}
EXPECTED_PERMISSIONS: dict[str, dict[str, set[str]]] = {
    "SUPER_ADMIN": {
        "admin_dashboard": {"read"},
        "admin_bins": {"read"},
        "admin_requests": {"read", "status"},
        "admin_results": {"read", "apply", "download"},
        "admin_raw_data": {"read"},
        "admin_members": {"read", "create", "update", "delete", "status"},
        "admin_permissions": {"read", "update"},
    },
    "MIDDLE_ADMIN": _MID,
    "ADMIN": {**_MID, "admin_results": {"read", "download"}},
    "USER": {"dashboard": {"read"}, "bins": {"read", "create"}},
}


def _expected_delegations() -> set[tuple[str, str, str, str]]:
    user_scopes = {
        ("dashboard", "access"),
        ("dashboard", "read"),
        ("bins", "access"),
        ("bins", "read"),
        ("bins", "create"),
    }
    admin_scopes = {(menu, "access") for menu in _MID} | {
        (menu, action) for menu, actions in _MID.items() for action in actions
    }
    result = {("MIDDLE_ADMIN", "ADMIN", menu, scope) for menu, scope in admin_scopes}
    result |= {("MIDDLE_ADMIN", "USER", menu, scope) for menu, scope in user_scopes}
    result |= {("ADMIN", "USER", menu, scope) for menu, scope in user_scopes}
    return result


def _seed(db: Session) -> str:
    out, err = io.StringIO(), io.StringIO()
    code = main(
        ["seed"], session_factory=lambda: nullcontext(db), console=Console(out=out, err=err)
    )
    assert code == 0, err.getvalue()
    return out.getvalue()


def _menu_rows(db: Session) -> list[tuple[Any, ...]]:
    parent = aliased(Menu)
    query = (
        select(
            Menu.key,
            Menu.name,
            Menu.path,
            parent.key,
            Menu.area,
            Menu.sort_order,
            Menu.available_actions,
            Menu.is_fixed,
        )
        .outerjoin(parent, Menu.parent_id == parent.id)
        .order_by(Menu.id)
    )
    return [tuple(row[:7]) + (bool(row[7]),) for row in db.execute(query)]


def _granted_permissions(db: Session) -> dict[str, dict[str, set[str]]]:
    result: dict[str, dict[str, set[str]]] = {}
    access = db.execute(
        select(Role.code, Menu.key)
        .select_from(RoleMenuAccess)
        .join(Role, RoleMenuAccess.role_id == Role.id)
        .join(Menu, RoleMenuAccess.menu_id == Menu.id)
        .where(RoleMenuAccess.granted.is_(True))
    )
    for role, menu in access:
        result.setdefault(role, {})[menu] = set()
    actions = db.execute(
        select(Role.code, Menu.key, RoleMenuAction.action)
        .select_from(RoleMenuAction)
        .join(Role, RoleMenuAction.role_id == Role.id)
        .join(Menu, RoleMenuAction.menu_id == Menu.id)
        .where(RoleMenuAction.granted.is_(True))
    )
    for role, menu, action in actions:
        result[role][menu].add(action)
    return result


def _delegations(db: Session) -> set[tuple[str, str, str, str]]:
    grantee, target = aliased(Role), aliased(Role)
    query = (
        select(grantee.code, target.code, Menu.key, Delegation.scope)
        .join(grantee, Delegation.grantee_role_id == grantee.id)
        .join(target, Delegation.target_role_id == target.id)
        .join(Menu, Delegation.menu_id == Menu.id)
        .where(Delegation.is_active.is_(True))
    )
    return {(grantee, target, menu, scope) for grantee, target, menu, scope in db.execute(query)}


# ---- 시드 내용(R-3·R-5) ----


def test_seed_creates_menu_tree_exactly_as_spec(db_session: Session) -> None:
    _seed(db_session)

    assert _menu_rows(db_session) == EXPECTED_MENUS
    assert all(
        is_active for (is_active,) in db_session.execute(select(Menu.is_active)).all()
    )  # 처음에는 모두 활성


def test_seed_creates_default_permission_table(db_session: Session) -> None:
    _seed(db_session)

    assert _granted_permissions(db_session) == EXPECTED_PERMISSIONS
    # 고정 메뉴·상위 메뉴에는 권한 행이 없다(고정 메뉴는 늘 접근, 상위 메뉴는 하위에서 정해짐).
    fixed_or_parent = {row[0] for row in EXPECTED_MENUS if row[3] is None or row[7]}
    rows = db_session.execute(
        select(Menu.key).join(RoleMenuAccess, RoleMenuAccess.menu_id == Menu.id)
    ).scalars()
    assert fixed_or_parent.isdisjoint(set(rows))


def test_seed_creates_default_delegations(db_session: Session) -> None:
    _seed(db_session)

    assert _delegations(db_session) == _expected_delegations()
    assert len(_expected_delegations()) == 31
    changed_by = db_session.execute(select(Delegation.changed_by_member_id)).scalars().all()
    assert set(changed_by) == {None}  # 시드는 작업자 계정이 없다


def test_seed_twice_keeps_the_same_rows(db_session: Session) -> None:
    first = _seed(db_session)
    counts = row_counts(db_session)
    second = _seed(db_session)

    assert counts == {
        "menu": 19,
        "role_menu_access": 23,
        "role_menu_action": 45,
        "delegation": 31,
    }
    assert row_counts(db_session) == counts
    assert "메뉴: 추가 19개" in first
    assert second.splitlines()[1:] == [
        "메뉴: 추가 0개, 갱신 0개, 전체 19개",
        "기본 권한: 접근권 추가 0개, 실행권 추가 0개",
        "기본 위임: 추가 0개, 전체 31개",
    ]
    assert _menu_rows(db_session) == EXPECTED_MENUS


# ---- 관리자가 바꾼 값은 시드를 다시 실행해도 그대로 ----


def test_reseed_keeps_admin_changes(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    assert (
        patch_menu(client, root, "dashboard", name="나의 대시보드", sort_order=5).status_code == 200
    )
    assert patch_menu(client, root, "admin_bins", is_active=False).status_code == 200
    assert put_access(client, root, "user", "bins", False).status_code == 200
    assert put_action(client, root, "admin", "admin_members", "update", False).status_code == 200
    search = call(
        client,
        root,
        "POST",
        f"{DELEGATIONS}/search",
        json={"grantee_role": "admin", "menu_key": "dashboard", "page": 1, "size": 10},
    )
    delegation_id = search.json()["items"][0]["id"]
    patched = call(
        client, root, "PATCH", f"{DELEGATIONS}/{delegation_id}", json={"is_active": False}
    )
    assert patched.status_code == 200
    counts = row_counts(db_session)

    output = _seed(db_session)

    assert "메뉴: 추가 0개, 갱신 0개" in output
    assert row_counts(db_session) == counts
    menus = {
        key: (name, order, bool(active))
        for key, name, order, active in db_session.execute(
            select(Menu.key, Menu.name, Menu.sort_order, Menu.is_active).execution_options(
                populate_existing=True
            )
        )
    }
    assert menus["dashboard"] == ("나의 대시보드", 5, True)
    assert menus["admin_bins"] == ("수거함", 2, False)
    assert access_state(db_session, RoleCode.USER, "bins") is False
    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "update") is False
    active = db_session.scalar(
        select(Delegation.is_active)
        .where(Delegation.id == delegation_id)
        .execution_options(populate_existing=True)
    )
    assert active is False


def test_reseed_restores_menu_structure_but_not_editable_fields(db_session: Session) -> None:
    _seed(db_session)
    db_session.execute(
        update(Menu)
        .where(Menu.key == "bins")
        .values(path="/x", available_actions="read", name="바뀐 이름", is_active=False)
    )
    db_session.commit()

    output = _seed(db_session)

    assert "메뉴: 추가 0개, 갱신 1개, 전체 19개" in output
    row = db_session.execute(
        select(Menu.path, Menu.available_actions, Menu.name, Menu.is_active)
        .where(Menu.key == "bins")
        .execution_options(populate_existing=True)
    ).one()
    assert tuple(row[:3]) == ("/bins", "read,create", "바뀐 이름") and not row[3]


def test_seed_fills_only_missing_rows(db_session: Session) -> None:
    _seed(db_session)
    db_session.execute(text("DELETE FROM role_menu_action WHERE action = 'create'"))
    db_session.commit()

    output = _seed(db_session)

    # 지운 행(사용자 bins create, 최고·중간·일반 관리자 admin_members create)만 다시 넣는다.
    assert "기본 권한: 접근권 추가 0개, 실행권 추가 4개" in output
    assert _granted_permissions(db_session) == EXPECTED_PERMISSIONS


# ---- 고유 제약(R-1) ----


def _ids(db: Session) -> tuple[Any, Any, Any]:
    role_id = db.scalar(select(Role.id).where(Role.code == "USER"))
    other = db.scalar(select(Role.id).where(Role.code == "ADMIN"))
    menu_id = db.scalar(select(Menu.id).where(Menu.key == "dashboard"))
    return role_id, other, menu_id


@pytest.mark.parametrize("kind", ["access", "action", "delegation"])
def test_duplicate_rows_are_rejected_by_unique_constraints(
    db_session: Session, seeded: None, kind: str
) -> None:
    user_id, admin_id, menu_id = _ids(db_session)
    rows: dict[str, Any] = {
        "access": RoleMenuAccess(role_id=user_id, menu_id=menu_id, granted=True),
        "action": RoleMenuAction(role_id=user_id, menu_id=menu_id, action="read", granted=True),
        "delegation": Delegation(
            grantee_role_id=admin_id,
            target_role_id=user_id,
            menu_id=menu_id,
            scope="read",
            is_active=False,
            changed_at=now_kst(),
        ),
    }

    savepoint = db_session.begin_nested()
    db_session.add(rows[kind])
    with pytest.raises(IntegrityError):
        db_session.flush()
    savepoint.rollback()


def test_seed_requires_roles_first(db_session: Session) -> None:
    permissions_service.seed_menus(db_session)

    with pytest.raises(RuntimeError):
        permissions_service.seed_default_permissions(db_session, now_kst())
