"""권한 변경 API 규칙(스토리 ③ AC-6): 역할 목록·역할별 권한 조회, 접근권·실행권 부여·회수."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.db import LOCK_CONFLICT_ATTEMPTS
from app.members.constants import RoleCode
from app.members.models import Role
from app.permissions import repository as permissions_repository
from app.permissions.models import Menu, RoleMenuAccess
from tests.auth_support import FakeClock, Tokens
from tests.permission_support import (
    ADMIN_PERMISSIONS,
    access_state,
    access_url,
    action_state,
    action_url,
    call,
    histories,
    history_count,
    login_as,
    permission_snapshot,
    put_access,
    put_action,
)


@pytest.fixture
def staff(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> dict[str, Tokens]:
    return {
        "root": login_as(client, db_session, RoleCode.SUPER_ADMIN),
        "mid": login_as(client, db_session, RoleCode.MIDDLE_ADMIN),
        "admin": login_as(client, db_session, RoleCode.ADMIN),
        "user": login_as(client, db_session, RoleCode.USER),
    }


def _error(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["code"]


# ---- 최고관리자 ----


@pytest.mark.parametrize(
    ("role", "code", "menu_key", "action"),
    [
        ("mid_admin", RoleCode.MIDDLE_ADMIN, "admin_results", "apply"),
        ("admin", RoleCode.ADMIN, "admin_members", "update"),
        ("user", RoleCode.USER, "bins", "create"),
    ],
)
def test_super_admin_grants_and_revokes_for_lower_roles(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    role: str,
    code: RoleCode,
    menu_key: str,
    action: str,
) -> None:
    root = staff["root"]

    revoked = put_action(client, root, role, menu_key, action, False)
    assert revoked.status_code == 200
    assert revoked.json() == {
        "role": role,
        "menu_key": menu_key,
        "scope": action,
        "granted": False,
        "changed": True,
    }
    assert action_state(db_session, code, menu_key, action) is False

    assert put_access(client, root, role, menu_key, False).json()["changed"] is True
    assert access_state(db_session, code, menu_key) is False
    # 접근을 회수해도 실행권 행은 지우지 않는다(값 그대로)
    assert action_state(db_session, code, menu_key, action) is False

    assert put_access(client, root, role, menu_key, True).json()["granted"] is True
    assert put_action(client, root, role, menu_key, action, True).json()["changed"] is True
    assert access_state(db_session, code, menu_key) is True
    assert action_state(db_session, code, menu_key, action) is True
    assert history_count(db_session) == 4


def test_super_admin_grants_a_cell_that_had_no_row(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "delete") is None

    response = put_action(client, staff["root"], "admin", "admin_members", "delete", True)

    assert response.status_code == 200 and response.json()["changed"] is True
    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "delete") is True


def test_super_admin_grants_access_that_had_no_row(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    """기본 시드는 고정이 아닌 메뉴의 접근권 행을 모두 넣으므로, 행 하나를 지운 상태(접근권
    없음)에서 부여하면 새 행이 생긴다."""
    db_session.execute(
        delete(RoleMenuAccess).where(
            RoleMenuAccess.role_id == select(Role.id).where(Role.code == "USER").scalar_subquery(),
            RoleMenuAccess.menu_id
            == select(Menu.id).where(Menu.key == "dashboard").scalar_subquery(),
        )
    )
    db_session.commit()
    assert access_state(db_session, RoleCode.USER, "dashboard") is None
    assert put_access(client, staff["root"], "user", "dashboard", False).json()["changed"] is False

    response = put_access(client, staff["root"], "user", "dashboard", True)

    assert response.status_code == 200 and response.json()["changed"] is True
    assert access_state(db_session, RoleCode.USER, "dashboard") is True
    assert [(h.scope, h.granted) for h in histories(db_session)] == [("access", True)]


def test_revoked_access_keeps_action_rows(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    assert put_access(client, staff["root"], "user", "bins", False).status_code == 200

    assert access_state(db_session, RoleCode.USER, "bins") is False
    assert action_state(db_session, RoleCode.USER, "bins", "read") is True
    assert action_state(db_session, RoleCode.USER, "bins", "create") is True


def test_super_admin_target_is_403_even_for_super_admin(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    before = permission_snapshot(db_session)

    for response in (
        put_access(client, staff["root"], "super_admin", "admin_members", False),
        put_action(client, staff["root"], "super_admin", "admin_members", "update", False),
    ):
        assert _error(response) == (403, "FORBIDDEN")
    assert permission_snapshot(db_session) == before


# ---- 중간관리자 ----


def test_middle_admin_changes_admin_and_user_within_delegation(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    mid = staff["mid"]

    assert put_action(client, mid, "admin", "admin_members", "update", False).status_code == 200
    assert put_access(client, mid, "admin", "admin_raw_data", False).status_code == 200
    assert put_action(client, mid, "user", "bins", "create", False).status_code == 200
    assert put_access(client, mid, "user", "dashboard", False).status_code == 200

    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "update") is False
    assert access_state(db_session, RoleCode.ADMIN, "admin_raw_data") is False
    assert action_state(db_session, RoleCode.USER, "bins", "create") is False
    assert access_state(db_session, RoleCode.USER, "dashboard") is False


@pytest.mark.parametrize(
    ("role", "menu_key", "action"),
    [
        ("admin", "admin_members", "delete"),  # 중간관리자에게 없는 기능 -> 위임 없음
        ("mid_admin", "admin_members", "update"),  # 동급
        ("super_admin", "admin_members", "update"),  # 상위
        ("mid_admin", "admin_members", None),
        ("super_admin", "admin_dashboard", None),
    ],
)
def test_middle_admin_outside_delegation_is_403(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    role: str,
    menu_key: str,
    action: str | None,
) -> None:
    before = permission_snapshot(db_session)
    mid = staff["mid"]

    for granted in (True, False):
        if action is None:
            response = put_access(client, mid, role, menu_key, granted)
        else:
            response = put_action(client, mid, role, menu_key, action, granted)
        assert _error(response) == (403, "FORBIDDEN")
    assert permission_snapshot(db_session) == before


def test_middle_admin_outside_delegated_menu_is_403(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    """최고관리자가 (중간관리자 -> 일반 관리자, admin_bins, access) 위임을 끄면 그 메뉴는
    범위 밖이다."""
    search = call(
        client,
        staff["root"],
        "POST",
        f"{ADMIN_PERMISSIONS}/delegations/search",
        json={
            "grantee_role": "mid_admin",
            "target_role": "admin",
            "menu_key": "admin_bins",
            "page": 1,
            "size": 10,
        },
    )
    access = next(item for item in search.json()["items"] if item["scope"] == "access")
    off = call(
        client,
        staff["root"],
        "PATCH",
        f"{ADMIN_PERMISSIONS}/delegations/{access['id']}",
        json={"is_active": False},
    )
    assert off.status_code == 200
    before = permission_snapshot(db_session)

    response = put_access(client, staff["mid"], "admin", "admin_bins", False)

    assert _error(response) == (403, "FORBIDDEN")
    assert permission_snapshot(db_session) == before
    # 같은 메뉴의 read 위임은 그대로 유효
    assert put_action(client, staff["mid"], "admin", "admin_bins", "read", False).status_code == 200


# ---- 일반 관리자 ----


def test_general_admin_changes_only_user_within_delegation(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    admin = staff["admin"]

    assert put_action(client, admin, "user", "bins", "create", False).status_code == 200
    assert put_access(client, admin, "user", "dashboard", False).status_code == 200
    before = permission_snapshot(db_session)

    for response in (
        put_action(client, admin, "admin", "admin_members", "update", False),
        put_access(client, admin, "admin", "admin_dashboard", False),
        put_access(client, admin, "mid_admin", "admin_dashboard", False),
        put_access(client, admin, "super_admin", "admin_dashboard", False),
    ):
        assert _error(response) == (403, "FORBIDDEN")
    assert permission_snapshot(db_session) == before


def test_role_without_permission_management_update_is_403(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    assert (
        put_action(
            client, staff["root"], "mid_admin", "admin_permissions", "update", False
        ).status_code
        == 200
    )
    before = permission_snapshot(db_session)

    denied = put_access(client, staff["mid"], "user", "bins", False)
    assert _error(denied) == (403, "FORBIDDEN")
    assert permission_snapshot(db_session) == before
    # 조회(read)는 그대로 된다
    assert call(client, staff["mid"], "GET", f"{ADMIN_PERMISSIONS}/roles").status_code == 200


# ---- 400·404 ----


@pytest.mark.parametrize(
    ("url", "status", "code"),
    [
        (access_url("user", "admin_dashboard"), 400, "MENU_AREA_MISMATCH"),
        (action_url("user", "admin_members", "read"), 400, "MENU_AREA_MISMATCH"),
        (access_url("admin", "dashboard"), 400, "MENU_AREA_MISMATCH"),
        (access_url("mid_admin", "bins"), 400, "MENU_AREA_MISMATCH"),
        (action_url("user", "dashboard", "delete"), 400, "ACTION_NOT_AVAILABLE"),
        (action_url("admin", "admin_bins", "apply"), 400, "ACTION_NOT_AVAILABLE"),
        (access_url("user", "user_analysis"), 400, "PARENT_MENU_NOT_ASSIGNABLE"),
        (action_url("admin", "admin_system", "read"), 400, "PARENT_MENU_NOT_ASSIGNABLE"),
        (access_url("user", "my_profile"), 400, "MENU_FIXED"),
        (access_url("user", "user_account"), 400, "MENU_FIXED"),
        (access_url("admin", "admin_my_password"), 400, "MENU_FIXED"),
        (action_url("admin", "admin_my_profile", "read"), 400, "MENU_FIXED"),
        (access_url("boss", "dashboard"), 404, "NOT_FOUND"),
        (access_url("USER", "dashboard"), 404, "NOT_FOUND"),
        (access_url("user", "no_such_menu"), 404, "NOT_FOUND"),
        (action_url("user", "no_such_menu", "read"), 404, "NOT_FOUND"),
    ],
)
def test_invalid_targets_are_rejected_without_changes(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    url: str,
    status: int,
    code: str,
) -> None:
    before = permission_snapshot(db_session)

    for granted in (True, False):
        response = call(client, staff["root"], "PUT", url, json={"granted": granted})
        assert _error(response) == (status, code), response.text
    assert permission_snapshot(db_session) == before


def test_unknown_action_and_bad_body_are_400(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    before = permission_snapshot(db_session)

    unknown = call(
        client, staff["root"], "PUT", action_url("user", "bins", "fly"), json={"granted": True}
    )
    assert (unknown.status_code, unknown.json()["code"], unknown.json()["field"]) == (
        400,
        "VALIDATION_ERROR",
        "action",
    )
    for body in ({}, {"granted": "maybe"}, {"granted": True, "extra": 1}):
        response = call(client, staff["root"], "PUT", access_url("user", "bins"), json=body)
        assert _error(response) == (400, "VALIDATION_ERROR")
    assert permission_snapshot(db_session) == before


def test_area_mismatch_is_400_for_delegated_roles_too(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    response = put_access(client, staff["mid"], "user", "admin_dashboard", True)

    assert _error(response) == (400, "MENU_AREA_MISMATCH")


# ---- 같은 값 ----


def test_same_value_is_200_without_change_or_history(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    before = permission_snapshot(db_session)

    granted_again = put_access(client, staff["root"], "user", "bins", True)
    assert granted_again.status_code == 200
    assert granted_again.json() == {
        "role": "user",
        "menu_key": "bins",
        "scope": "access",
        "granted": True,
        "changed": False,
    }
    # 행이 없는 칸(부여된 적 없음)을 회수해도 같은 값
    never = put_action(client, staff["root"], "admin", "admin_members", "delete", False)
    assert never.status_code == 200 and never.json()["changed"] is False
    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "delete") is None
    assert permission_snapshot(db_session) == before

    assert put_access(client, staff["root"], "user", "bins", False).json()["changed"] is True
    count = history_count(db_session)
    again = put_access(client, staff["root"], "user", "bins", False)
    assert again.status_code == 200 and again.json()["changed"] is False
    assert history_count(db_session) == count


def test_each_change_records_one_history_row(
    client: TestClient, db_session: Session, staff: dict[str, Tokens], clock: FakeClock
) -> None:
    put_action(client, staff["mid"], "admin", "admin_results", "read", True)  # 같은 값: 이력 없음
    put_action(client, staff["mid"], "user", "bins", "create", False)
    put_access(client, staff["admin"], "user", "dashboard", False)

    rows = histories(db_session)
    assert [(h.kind, h.scope, h.granted) for h in rows] == [
        ("permission", "create", False),
        ("permission", "access", False),
    ]
    assert all(h.changed_at == clock.now for h in rows)


# ---- 역할 목록·역할별 권한 조회 ----


@pytest.mark.parametrize(
    ("who", "expected"),
    [
        ("root", [False, True, True, True]),
        ("mid", [False, False, True, True]),
        ("admin", [False, False, False, True]),
    ],
)
def test_role_list_shows_manageable_roles(
    client: TestClient, staff: dict[str, Tokens], who: str, expected: list[bool]
) -> None:
    response = call(client, staff[who], "GET", f"{ADMIN_PERMISSIONS}/roles")

    assert response.status_code == 200
    roles = response.json()["roles"]
    assert [(r["role"], r["name"]) for r in roles] == [
        ("super_admin", "최고관리자"),
        ("mid_admin", "중간관리자"),
        ("admin", "일반 관리자"),
        ("user", "사용자"),
    ]
    assert [r["manageable"] for r in roles] == expected


def _cells(menus: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    cells: dict[str, dict[str, Any]] = {}
    for parent in menus:
        assert parent["access"] is None and parent["actions"] == []
        for child in parent["children"]:
            cells[child["key"]] = child
    return cells


def test_role_permissions_for_super_admin_viewing_user(
    client: TestClient, staff: dict[str, Tokens]
) -> None:
    response = call(client, staff["root"], "GET", f"{ADMIN_PERMISSIONS}/roles/user")

    assert response.status_code == 200
    body = response.json()
    assert (body["role"], body["name"], body["area"], body["manageable"]) == (
        "user",
        "사용자",
        "user",
        True,
    )
    assert [m["key"] for m in body["menus"]] == ["user_analysis", "user_account"]
    cells = _cells(body["menus"])
    assert cells["bins"]["access"] == {"granted": True, "editable": True}
    assert cells["bins"]["actions"] == [
        {"action": "read", "granted": True, "editable": True},
        {"action": "create", "granted": True, "editable": True},
    ]
    assert cells["my_profile"]["access"] == {"granted": True, "editable": False}
    assert cells["my_profile"]["is_fixed"] is True and cells["my_profile"]["actions"] == []


def test_role_permissions_show_what_the_requester_may_change(
    client: TestClient, staff: dict[str, Tokens]
) -> None:
    put_action(client, staff["root"], "admin", "admin_members", "update", False)

    as_mid = call(client, staff["mid"], "GET", f"{ADMIN_PERMISSIONS}/roles/admin").json()
    cells = _cells(as_mid["menus"])
    members = {cell["action"]: cell for cell in cells["admin_members"]["actions"]}
    assert members["update"] == {"action": "update", "granted": False, "editable": True}
    assert members["delete"] == {"action": "delete", "granted": False, "editable": False}
    assert cells["admin_members"]["access"] == {"granted": True, "editable": True}
    assert as_mid["manageable"] is True

    own = call(client, staff["mid"], "GET", f"{ADMIN_PERMISSIONS}/roles/mid_admin").json()
    assert own["manageable"] is False
    own_cells = _cells(own["menus"])
    assert all(
        not cell["editable"]
        for menu in own_cells.values()
        for cell in [menu["access"], *menu["actions"]]
    )


def test_role_permissions_unknown_role_is_404(client: TestClient, staff: dict[str, Tokens]) -> None:
    response = call(client, staff["root"], "GET", f"{ADMIN_PERMISSIONS}/roles/boss")

    assert _error(response) == (404, "NOT_FOUND")


# ---- 동시 변경: 다른 요청이 먼저 같은 칸을 넣은 경우 ----


def test_concurrent_insert_of_same_cell_is_retried_as_no_change(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """잠금 읽기에서 행을 못 봤는데 그 사이 다른 요청이 같은 칸을 먼저 넣은 경우: 고유 제약 위반으로
    롤백하고 다시 해서, 먼저 들어간 값과 같으면 변경 없이 200(이력 없음)."""
    assert (
        put_action(client, staff["root"], "admin", "admin_members", "delete", True).status_code
        == 200
    )
    count = history_count(db_session)
    real_get_action = permissions_repository.get_action
    calls: list[bool] = []

    def miss_once(*args: Any, **kwargs: Any) -> Any:
        calls.append(kwargs.get("for_update", False))
        if len(calls) == 1:
            return None  # 다른 요청의 INSERT가 아직 보이지 않은 것처럼
        return real_get_action(*args, **kwargs)

    monkeypatch.setattr(permissions_repository, "get_action", miss_once)

    response = put_action(client, staff["root"], "admin", "admin_members", "delete", True)

    assert response.status_code == 200
    assert response.json()["changed"] is False
    assert calls == [True, True]  # 고유 제약 위반 뒤 한 번 더(잠금 읽기)
    assert history_count(db_session) == count
    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "delete") is True


def test_repeated_write_failure_is_not_swallowed(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """다시 해도 계속 실패하면(재시도 횟수 초과) 오류를 숨기지 않고 500이며 아무것도 저장하지
    않는다."""
    before = permission_snapshot(db_session)
    calls: list[int] = []

    def always_fails(*args: Any, **kwargs: Any) -> Any:
        calls.append(1)
        raise IntegrityError("INSERT", {}, Exception(1062, "Duplicate entry"))

    monkeypatch.setattr(permissions_repository, "get_action", always_fails)

    response = put_action(client, staff["root"], "admin", "admin_members", "delete", True)

    assert response.status_code == 500
    assert response.json()["code"] == "INTERNAL_ERROR"
    assert len(calls) == LOCK_CONFLICT_ATTEMPTS
    assert permission_snapshot(db_session) == before
