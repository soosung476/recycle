"""내 메뉴·실행권 조회 `GET /api/v1/auth/permissions`(스토리 ③ AC-2·AC-3)."""

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.permissions.models import Menu
from tests.auth_support import FakeClock, login_response, make_member, tokens_from
from tests.permission_support import (
    MY_PERMISSIONS,
    call,
    leaf_actions,
    login_as,
    my_menus,
    parent_keys,
    patch_menu,
    put_access,
    put_action,
)


def _leaf(key: str, name: str, path: str, actions: list[str]) -> dict[str, Any]:
    return {"key": key, "name": name, "path": path, "children": [], "actions": actions}


def _group(key: str, name: str, children: list[dict[str, Any]]) -> dict[str, Any]:
    return {"key": key, "name": name, "path": None, "children": children, "actions": []}


USER_MENUS = [
    _group(
        "user_analysis",
        "분석",
        [
            _leaf("dashboard", "대시보드", "/dashboard", ["read"]),
            _leaf("bins", "수거함", "/bins", ["read", "create"]),
        ],
    ),
    _group(
        "user_account",
        "내 계정",
        [
            _leaf("my_profile", "내 정보", "/me", []),
            _leaf("my_password", "비밀번호 변경", "/me/password", []),
        ],
    ),
]

SUPER_ADMIN_MENUS = [
    _group(
        "admin_analysis",
        "분석",
        [
            _leaf("admin_dashboard", "대시보드", "/admin/dashboard", ["read"]),
            _leaf("admin_bins", "수거함", "/admin/bins", ["read"]),
        ],
    ),
    _group(
        "admin_operations",
        "운영",
        [
            _leaf("admin_requests", "조치 요청 관리", "/admin/requests", ["read", "status"]),
            _leaf(
                "admin_results",
                "전처리 결과 관리",
                "/admin/results",
                ["read", "apply", "download"],
            ),
            _leaf("admin_raw_data", "별도 데이터 관리", "/admin/raw-data", ["read"]),
        ],
    ),
    _group(
        "admin_system",
        "시스템",
        [
            _leaf(
                "admin_members",
                "회원 관리",
                "/admin/members",
                ["read", "create", "update", "delete", "status"],
            ),
            _leaf("admin_permissions", "권한·메뉴 관리", "/admin/permissions", ["read", "update"]),
        ],
    ),
    _group(
        "admin_account",
        "내 계정",
        [
            _leaf("admin_my_profile", "내 정보", "/admin/me", []),
            _leaf("admin_my_password", "비밀번호 변경", "/admin/me/password", []),
        ],
    ),
]


def _assert_node_shape(node: dict[str, Any]) -> None:
    assert set(node) == {"key", "name", "path", "children", "actions"}
    for child in node["children"]:
        _assert_node_shape(child)


# ---- AC-2: 기본 시드 상태 ----


def test_user_gets_user_area_menus_only(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    tokens = login_as(client, db_session, RoleCode.USER)

    response = call(client, tokens, "GET", MY_PERMISSIONS)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"menus"}
    for node in body["menus"]:
        _assert_node_shape(node)
    assert body == {"menus": USER_MENUS}


def test_super_admin_gets_all_admin_menus_with_all_actions(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)

    response = call(client, tokens, "GET", MY_PERMISSIONS)

    assert response.status_code == 200
    assert response.json() == {"menus": SUPER_ADMIN_MENUS}


def test_middle_and_general_admin_get_their_default_actions(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    admin = login_as(client, db_session, RoleCode.ADMIN)

    mid_actions = leaf_actions(my_menus(client, mid))
    admin_actions = leaf_actions(my_menus(client, admin))

    assert mid_actions["admin_results"] == ["read", "apply", "download"]
    assert mid_actions["admin_members"] == ["read", "create", "update", "status"]
    assert admin_actions["admin_results"] == ["read", "download"]
    assert set(admin_actions) == set(mid_actions)
    assert "dashboard" not in mid_actions  # 사용자 영역 메뉴는 관리자에게 보이지 않는다


def test_flagged_member_gets_empty_menus(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    make_member(db_session, "temp01", must_change_password=True)
    tokens = tokens_from(login_response(client, "temp01"))

    response = call(client, tokens, "GET", MY_PERMISSIONS)

    assert response.status_code == 200
    assert response.json() == {"menus": []}


def test_unauthenticated_gets_401(client: TestClient, seeded: None) -> None:
    response = call(client, None, "GET", MY_PERMISSIONS)

    assert response.status_code == 401
    assert response.json()["code"] == "UNAUTHORIZED"


# ---- AC-3: 비활성화·회수가 다음 요청에 반영(재로그인 없이) ----


def test_deactivated_menu_and_parent_disappear_and_come_back(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    user = login_as(client, db_session, RoleCode.USER)

    assert patch_menu(client, root, "bins", is_active=False).status_code == 200
    assert leaf_actions(my_menus(client, user)) == {
        "dashboard": ["read"],
        "my_profile": [],
        "my_password": [],
    }

    assert patch_menu(client, root, "user_analysis", is_active=False).status_code == 200
    assert parent_keys(my_menus(client, user)) == ["user_account"]

    assert patch_menu(client, root, "user_analysis", is_active=True).status_code == 200
    assert patch_menu(client, root, "bins", is_active=True).status_code == 200
    assert my_menus(client, user) == USER_MENUS


def test_revoked_access_disappears_and_parent_without_children_is_dropped(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    user = login_as(client, db_session, RoleCode.USER)

    assert put_access(client, root, "user", "dashboard", False).status_code == 200
    menus = my_menus(client, user)
    assert leaf_actions(menus) == {"bins": ["read", "create"], "my_profile": [], "my_password": []}

    assert put_access(client, root, "user", "bins", False).status_code == 200
    menus = my_menus(client, user)
    assert parent_keys(menus) == ["user_account"]  # 볼 하위가 없는 '분석'은 빠진다

    assert put_access(client, root, "user", "dashboard", True).status_code == 200
    assert put_access(client, root, "user", "bins", True).status_code == 200
    assert my_menus(client, user) == USER_MENUS  # 실행권 행은 남아 있어 그대로 돌아온다


def test_revoked_action_is_removed_from_actions_only(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    user = login_as(client, db_session, RoleCode.USER)

    assert put_action(client, root, "user", "bins", "create", False).status_code == 200
    assert leaf_actions(my_menus(client, user))["bins"] == ["read"]

    assert put_action(client, root, "user", "bins", "create", True).status_code == 200
    assert leaf_actions(my_menus(client, user))["bins"] == ["read", "create"]


def test_order_and_name_changes_apply_on_next_request(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    user = login_as(client, db_session, RoleCode.USER)

    assert patch_menu(client, root, "user_account", sort_order=0).status_code == 200
    assert patch_menu(client, root, "bins", sort_order=0, name="  우리 수거함 ").status_code == 200

    menus = my_menus(client, user)
    assert parent_keys(menus) == ["user_account", "user_analysis"]
    assert [(c["key"], c["name"]) for c in menus[1]["children"]] == [
        ("bins", "우리 수거함"),
        ("dashboard", "대시보드"),
    ]


def test_direct_db_change_is_seen_without_cache(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    """같은 세션(식별자 맵)에 메뉴 객체가 올라와 있어도 매 요청 DB 값을 읽는다(K10)."""
    user = login_as(client, db_session, RoleCode.USER)
    assert my_menus(client, user) == USER_MENUS

    db_session.execute(update(Menu).where(Menu.key == "dashboard").values(is_active=False))
    db_session.commit()
    assert "dashboard" not in leaf_actions(my_menus(client, user))

    db_session.execute(update(Menu).where(Menu.key == "dashboard").values(is_active=True))
    db_session.commit()
    assert my_menus(client, user) == USER_MENUS
