"""권한 변경 이력(스토리 ③ AC-9): 변경마다 정확히 1건, 검색 필터·페이지·최신순·날짜 형식."""

from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.auth_support import FakeClock, Tokens
from tests.permission_support import (
    DELEGATIONS,
    HISTORY_SEARCH,
    call,
    history_count,
    login_as,
    patch_menu,
    put_access,
    put_action,
)

ITEM_KEYS = {
    "id",
    "kind",
    "role",
    "target_role",
    "menu_key",
    "menu_name",
    "scope",
    "granted",
    "before",
    "after",
    "changed_by_login_id",
    "changed_by_display_name",
    "changed_at",
}


def _kst(clock: FakeClock, delta: timedelta = timedelta()) -> str:
    return (clock.now + delta).strftime("%Y-%m-%d %H:%M:%S")


def _search(client: TestClient, tokens: Tokens, **body: Any) -> dict[str, Any]:
    response = call(client, tokens, "POST", HISTORY_SEARCH, json={"page": 1, "size": 100, **body})
    assert response.status_code == 200, response.text
    return response.json()


@pytest.fixture
def staff(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> dict[str, Tokens]:
    return {
        "root": login_as(client, db_session, RoleCode.SUPER_ADMIN),
        "mid": login_as(client, db_session, RoleCode.MIDDLE_ADMIN),
    }


@pytest.fixture
def scenario(
    client: TestClient, db_session: Session, staff: dict[str, Tokens], clock: FakeClock
) -> dict[str, str]:
    """1분 간격으로 변경 5건: 권한 회수(중간관리자) -> 권한 부여(최고관리자) -> 메뉴 설정 ->
    위임 끔 -> 위임 생성. 각 시각(KST 문자열)을 돌려준다."""
    times: dict[str, str] = {}

    clock.advance(minutes=1)
    assert put_action(client, staff["mid"], "user", "bins", "create", False).status_code == 200
    times["revoke"] = _kst(clock)

    clock.advance(minutes=1)
    assert put_access(client, staff["root"], "admin", "admin_requests", False).status_code == 200
    times["grant"] = _kst(clock)  # 회수(False)지만 최고관리자가 한 권한 변경

    clock.advance(minutes=1)
    assert patch_menu(client, staff["root"], "dashboard", name="새 대시보드").status_code == 200
    times["menu"] = _kst(clock)

    clock.advance(minutes=1)
    search = call(
        client,
        staff["root"],
        "POST",
        f"{DELEGATIONS}/search",
        json={"grantee_role": "admin", "menu_key": "bins", "page": 1, "size": 10},
    ).json()
    create_scope = next(i for i in search["items"] if i["scope"] == "create")
    off = call(
        client,
        staff["root"],
        "PATCH",
        f"{DELEGATIONS}/{create_scope['id']}",
        json={"is_active": False},
    )
    assert off.status_code == 200
    times["delegation_off"] = _kst(clock)

    clock.advance(minutes=1)
    created = call(
        client,
        staff["root"],
        "POST",
        DELEGATIONS,
        json={
            "grantee_role": "mid_admin",
            "target_role": "admin",
            "menu_key": "admin_members",
            "scope": "delete",
        },
    )
    assert created.status_code == 201
    times["delegation_create"] = _kst(clock)
    return times


def test_each_change_leaves_exactly_one_history_row(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    scenario: dict[str, str],
) -> None:
    result = _search(client, staff["root"])

    assert result["total"] == 5 == history_count(db_session)
    items = result["items"]
    assert all(set(item) == ITEM_KEYS for item in items)
    trimmed = [{k: v for k, v in item.items() if k != "id"} for item in items]
    assert trimmed == [  # 최신순
        {
            "kind": "delegation",
            "role": "mid_admin",
            "target_role": "admin",
            "menu_key": "admin_members",
            "menu_name": "회원 관리",
            "scope": "delete",
            "granted": True,
            "before": None,
            "after": {"is_active": True},
            "changed_by_login_id": "root01",
            "changed_by_display_name": "최고",
            "changed_at": scenario["delegation_create"],
        },
        {
            "kind": "delegation",
            "role": "admin",
            "target_role": "user",
            "menu_key": "bins",
            "menu_name": "수거함",
            "scope": "create",
            "granted": False,
            "before": {"is_active": True},
            "after": {"is_active": False},
            "changed_by_login_id": "root01",
            "changed_by_display_name": "최고",
            "changed_at": scenario["delegation_off"],
        },
        {
            "kind": "menu",
            "role": None,
            "target_role": None,
            "menu_key": "dashboard",
            "menu_name": "새 대시보드",
            "scope": None,
            "granted": None,
            "before": {"name": "대시보드"},
            "after": {"name": "새 대시보드"},
            "changed_by_login_id": "root01",
            "changed_by_display_name": "최고",
            "changed_at": scenario["menu"],
        },
        {
            "kind": "permission",
            "role": "admin",
            "target_role": None,
            "menu_key": "admin_requests",
            "menu_name": "조치 요청 관리",
            "scope": "access",
            "granted": False,
            "before": {"granted": True},
            "after": {"granted": False},
            "changed_by_login_id": "root01",
            "changed_by_display_name": "최고",
            "changed_at": scenario["grant"],
        },
        {
            "kind": "permission",
            "role": "user",
            "target_role": None,
            "menu_key": "bins",
            "menu_name": "수거함",
            "scope": "create",
            "granted": False,
            "before": {"granted": True},
            "after": {"granted": False},
            "changed_by_login_id": "mid01",
            "changed_by_display_name": "중간",
            "changed_at": scenario["revoke"],
        },
    ]


def test_grant_after_revoke_records_granted_true(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    put_access(client, staff["root"], "user", "dashboard", False)
    put_access(client, staff["root"], "user", "dashboard", True)
    put_access(client, staff["root"], "user", "dashboard", True)  # 같은 값: 이력 없음

    items = _search(client, staff["root"])["items"]
    assert [(i["scope"], i["granted"]) for i in items] == [("access", True), ("access", False)]


def test_filters(client: TestClient, staff: dict[str, Tokens], scenario: dict[str, str]) -> None:
    root = staff["root"]

    def kinds(**body: Any) -> list[tuple[str, str | None]]:
        return [(i["kind"], i["menu_key"]) for i in _search(client, root, **body)["items"]]

    assert kinds(role="user") == [("permission", "bins")]
    assert kinds(role="admin") == [("delegation", "bins"), ("permission", "admin_requests")]
    assert kinds(menu_key="bins") == [("delegation", "bins"), ("permission", "bins")]
    assert kinds(kind="menu") == [("menu", "dashboard")]
    assert kinds(kind="delegation") == [("delegation", "admin_members"), ("delegation", "bins")]
    assert kinds(kind="permission", role="admin") == [("permission", "admin_requests")]
    assert kinds(menu_key="nope") == []

    # 기간: changed_from <= 시각 < changed_to
    assert kinds(changed_from=scenario["grant"], changed_to=scenario["delegation_off"]) == [
        ("menu", "dashboard"),
        ("permission", "admin_requests"),
    ]
    assert kinds(changed_from=scenario["delegation_create"]) == [("delegation", "admin_members")]
    assert kinds(changed_to=scenario["grant"]) == [("permission", "bins")]


def test_paging(client: TestClient, staff: dict[str, Tokens], scenario: dict[str, str]) -> None:
    everything = _search(client, staff["root"])["items"]

    first = call(client, staff["root"], "POST", HISTORY_SEARCH, json={"page": 1, "size": 2}).json()
    third = call(client, staff["root"], "POST", HISTORY_SEARCH, json={"page": 3, "size": 2}).json()

    assert (first["total"], first["page"], first["size"]) == (5, 1, 2)
    assert first["items"] == everything[:2]
    assert (third["total"], third["page"], third["size"]) == (5, 3, 2)
    assert third["items"] == everything[4:]


def test_same_second_changes_are_newest_first(client: TestClient, staff: dict[str, Tokens]) -> None:
    for menu in ("dashboard", "bins"):
        put_access(client, staff["root"], "user", menu, False)

    items = _search(client, staff["root"])["items"]

    assert [i["menu_key"] for i in items] == ["bins", "dashboard"]


@pytest.mark.parametrize(
    ("body", "code", "field"),
    [
        ({"changed_from": "2026-12-03T00:00:00"}, "INVALID_DATETIME", "changed_from"),
        ({"changed_to": "2026-12-03"}, "INVALID_DATETIME", "changed_to"),
        ({"changed_from": "2026-12-03 00:00:00+09:00"}, "INVALID_DATETIME", "changed_from"),
        (
            {"changed_from": "2026-12-03 10:00:00", "changed_to": "2026-12-03 10:00:00"},
            "INVALID_RANGE",
            "changed_to",
        ),
        (
            {"changed_from": "2026-12-03 10:00:01", "changed_to": "2026-12-03 10:00:00"},
            "INVALID_RANGE",
            "changed_to",
        ),
        ({"kind": "other"}, "VALIDATION_ERROR", "kind"),
        ({"role": "boss"}, "VALIDATION_ERROR", "role"),
        ({"size": 0}, "VALIDATION_ERROR", "size"),
    ],
)
def test_invalid_search_is_400(
    client: TestClient, staff: dict[str, Tokens], body: dict[str, Any], code: str, field: str
) -> None:
    response = call(
        client, staff["root"], "POST", HISTORY_SEARCH, json={"page": 1, "size": 10, **body}
    )

    assert response.status_code == 400
    assert (response.json()["code"], response.json()["field"]) == (code, field)


def test_history_needs_permission_menu_read(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    admin = login_as(client, db_session, RoleCode.ADMIN)
    assert _search(client, admin)["total"] == 0

    put_action(client, root, "admin", "admin_permissions", "read", False)

    denied = call(client, admin, "POST", HISTORY_SEARCH, json={"page": 1, "size": 10})
    assert denied.status_code == 403
    assert call(client, None, "POST", HISTORY_SEARCH, json={}).status_code == 401
