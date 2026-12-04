"""메뉴 설정 API(스토리 ③ AC-8): 최고관리자만 이름·순서·활성 변경, 추가·삭제 경로 없음."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.auth_support import FakeClock, Tokens
from tests.permission_support import (
    ADMIN_MENUS,
    call,
    histories,
    history_count,
    login_as,
    patch_menu,
    permission_snapshot,
)


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None, clock: FakeClock) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _tree(client: TestClient, tokens: Tokens) -> list[dict[str, Any]]:
    response = call(client, tokens, "GET", ADMIN_MENUS)
    assert response.status_code == 200, response.text
    return response.json()["menus"]


def _by_key(menus: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for parent in menus:
        result[parent["key"]] = parent
        for child in parent["children"]:
            result[child["key"]] = child
    return result


def test_super_admin_reads_full_tree(client: TestClient, root: Tokens) -> None:
    menus = _tree(client, root)

    assert [m["key"] for m in menus] == [
        "user_analysis",
        "user_account",
        "admin_analysis",
        "admin_operations",
        "admin_system",
        "admin_account",
    ]
    nodes = _by_key(menus)
    assert len(nodes) == 19
    assert nodes["admin_results"] == {
        "key": "admin_results",
        "name": "전처리 결과 관리",
        "path": "/admin/results",
        "area": "admin",
        "sort_order": 2,
        "is_active": True,
        "is_fixed": False,
        "available_actions": ["read", "apply", "download"],
        "children": [],
    }
    assert nodes["user_account"]["is_fixed"] is True
    assert nodes["user_account"]["path"] is None
    assert nodes["user_account"]["area"] == "user"
    assert [c["key"] for c in nodes["user_account"]["children"]] == ["my_profile", "my_password"]


def test_super_admin_changes_name_order_and_active_with_history(
    client: TestClient, db_session: Session, root: Tokens, clock: FakeClock
) -> None:
    response = patch_menu(client, root, "admin_bins", name="  수거함 현황  ", sort_order=0)

    assert response.status_code == 200
    body = response.json()
    assert (body["key"], body["name"], body["sort_order"], body["is_active"]) == (
        "admin_bins",
        "수거함 현황",
        0,
        True,
    )
    tree = _tree(client, root)
    assert [c["key"] for c in _by_key(tree)["admin_analysis"]["children"]] == [
        "admin_bins",
        "admin_dashboard",
    ]

    clock.advance(minutes=1)
    off = patch_menu(client, root, "admin_operations", is_active=False)
    assert off.status_code == 200 and off.json()["is_active"] is False
    assert [c["key"] for c in off.json()["children"]] == [
        "admin_requests",
        "admin_results",
        "admin_raw_data",
    ]
    assert _by_key(_tree(client, root))["admin_operations"]["is_active"] is False

    rows = histories(db_session)
    assert [(h.kind, h.role_id, h.scope, h.granted) for h in rows] == [
        ("menu", None, None, None),
        ("menu", None, None, None),
    ]
    assert rows[0].before_value == '{"name": "수거함", "sort_order": 2}'
    assert rows[0].after_value == '{"name": "수거함 현황", "sort_order": 0}'
    assert rows[1].before_value == '{"is_active": true}'
    assert rows[1].after_value == '{"is_active": false}'
    assert rows[1].changed_at == clock.now


def test_fixed_menu_can_be_renamed_but_not_deactivated(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    for key in ("user_account", "my_profile", "admin_my_password"):
        before = permission_snapshot(db_session)
        response = patch_menu(client, root, key, is_active=False)
        assert response.status_code == 400
        assert response.json() == {
            "code": "MENU_FIXED",
            "message": "고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다.",
            "field": "is_active",
        }
        assert permission_snapshot(db_session) == before

    renamed = patch_menu(client, root, "my_profile", name="나의 정보", sort_order=3, is_active=True)
    assert renamed.status_code == 200
    assert (renamed.json()["name"], renamed.json()["sort_order"]) == ("나의 정보", 3)


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"name": "   "}, "name"),
        ({"name": ""}, "name"),
        ({"name": "가" * 51}, "name"),
        ({"name": None}, "name"),
        ({"name": 3}, "name"),
        ({"sort_order": -1}, "sort_order"),
        ({"sort_order": 1.5}, "sort_order"),
        ({"sort_order": None}, "sort_order"),
        ({"sort_order": 2_147_483_648}, "sort_order"),
        ({"is_active": None}, "is_active"),
        ({"is_active": "maybe"}, "is_active"),
        ({"key": "x"}, "key"),
        ({"path": "/x"}, "path"),
    ],
)
def test_invalid_menu_settings_are_400_with_field(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    body: dict[str, Any],
    field: str,
) -> None:
    before = permission_snapshot(db_session)

    response = call(client, root, "PATCH", f"{ADMIN_MENUS}/dashboard", json=body)

    assert response.status_code == 400, response.text
    assert response.json()["field"] == field
    assert permission_snapshot(db_session) == before


def test_name_boundaries(client: TestClient, root: Tokens) -> None:
    assert patch_menu(client, root, "dashboard", name="가" * 50).json()["name"] == "가" * 50
    assert patch_menu(client, root, "dashboard", name=" 가 ").json()["name"] == "가"
    assert patch_menu(client, root, "dashboard", sort_order=0).json()["sort_order"] == 0


def test_unknown_menu_is_404(client: TestClient, root: Tokens) -> None:
    response = patch_menu(client, root, "no_such_menu", name="x")

    assert response.status_code == 404 and response.json()["code"] == "NOT_FOUND"


def test_same_values_are_200_without_history(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    response = patch_menu(client, root, "dashboard", name="대시보드", sort_order=1, is_active=True)
    empty = patch_menu(client, root, "dashboard")

    assert response.status_code == 200 and empty.status_code == 200
    assert history_count(db_session) == 0


@pytest.mark.parametrize("role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_other_admins_cannot_read_or_change_menus(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock, role: RoleCode
) -> None:
    tokens = login_as(client, db_session, role)
    before = permission_snapshot(db_session)

    read = call(client, tokens, "GET", ADMIN_MENUS)
    change = patch_menu(client, tokens, "dashboard", name="바꿈")
    deactivate = patch_menu(client, tokens, "admin_bins", is_active=False)

    for response in (read, change, deactivate):
        assert response.status_code == 403 and response.json()["code"] == "FORBIDDEN"
    assert permission_snapshot(db_session) == before


def test_super_admin_can_reactivate_even_permission_menu(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    """권한·메뉴 관리 메뉴(또는 그 상위)를 꺼도 메뉴 설정 API는 역할로만 막으므로 다시 켤 수
    있다."""
    assert patch_menu(client, root, "admin_system", is_active=False).status_code == 200
    assert call(client, root, "GET", "/api/v1/admin/permissions/roles").status_code == 403

    assert patch_menu(client, root, "admin_system", is_active=True).status_code == 200
    assert call(client, root, "GET", "/api/v1/admin/permissions/roles").status_code == 200


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("POST", ADMIN_MENUS),
        ("DELETE", f"{ADMIN_MENUS}/dashboard"),
        ("PUT", f"{ADMIN_MENUS}/dashboard"),
        ("POST", f"{ADMIN_MENUS}/dashboard"),
        ("DELETE", ADMIN_MENUS),
    ],
)
def test_there_is_no_add_or_delete_menu_route(
    client: TestClient, root: Tokens, method: str, url: str
) -> None:
    response = call(client, root, method, url, json={"key": "new_menu", "name": "새 메뉴"})

    assert response.status_code in (404, 405)


def test_openapi_has_no_menu_add_or_delete(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]

    assert set(paths[ADMIN_MENUS]) == {"get"}
    assert set(paths[f"{ADMIN_MENUS}/{{menu_key}}"]) == {"patch"}
