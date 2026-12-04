"""위임 API(스토리 ③ AC-7): 검색·생성·유효 여부 변경과 위임을 끈 뒤의 권한 변경(K4)."""

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.permissions import repository as permissions_repository
from app.permissions.models import Delegation
from tests.auth_support import KST_DATETIME, FakeClock, Tokens
from tests.permission_support import (
    DELEGATIONS,
    access_state,
    action_state,
    call,
    histories,
    login_as,
    permission_snapshot,
    put_access,
    put_action,
)

SEARCH = f"{DELEGATIONS}/search"
ITEM_KEYS = {
    "id",
    "grantee_role",
    "target_role",
    "menu_key",
    "menu_name",
    "scope",
    "is_active",
    "changed_by_login_id",
    "changed_by_display_name",
    "changed_at",
}


@pytest.fixture
def staff(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> dict[str, Tokens]:
    return {
        "root": login_as(client, db_session, RoleCode.SUPER_ADMIN),
        "mid": login_as(client, db_session, RoleCode.MIDDLE_ADMIN),
        "admin": login_as(client, db_session, RoleCode.ADMIN),
    }


def _create(client: TestClient, tokens: Tokens, **body: Any) -> Any:
    return call(client, tokens, "POST", DELEGATIONS, json=body)


def _search(client: TestClient, tokens: Tokens, **body: Any) -> dict[str, Any]:
    response = call(client, tokens, "POST", SEARCH, json={"page": 1, "size": 100, **body})
    assert response.status_code == 200, response.text
    return response.json()


def _find(client: TestClient, tokens: Tokens, grantee: str, target: str, menu: str, scope: str):
    items = _search(client, tokens, grantee_role=grantee, target_role=target, menu_key=menu)
    return next(item for item in items["items"] if item["scope"] == scope)


def _patch(client: TestClient, tokens: Tokens, delegation_id: str, is_active: bool) -> Any:
    return call(
        client, tokens, "PATCH", f"{DELEGATIONS}/{delegation_id}", json={"is_active": is_active}
    )


# ---- 생성 ----


def _remove_default_delegation(
    client: TestClient, db_session: Session, root: Tokens, menu: str, scope: str
) -> None:
    """기본 위임은 (일반 관리자 -> 사용자)의 사용자 메뉴 칸을 모두 채우므로, 새 위임을 만들 칸을
    비우기 위해 그 칸 하나를 DB에서 지운다(테스트 준비)."""
    item = _find(client, root, "admin", "user", menu, scope)
    db_session.execute(delete(Delegation).where(Delegation.id == uuid.UUID(item["id"])))
    db_session.commit()


def test_super_admin_creates_delegation_for_admin_and_duplicate_is_409(
    client: TestClient, db_session: Session, staff: dict[str, Tokens], clock: FakeClock
) -> None:
    _remove_default_delegation(client, db_session, staff["root"], "dashboard", "read")
    body = {
        "grantee_role": "admin",
        "target_role": "user",
        "menu_key": "dashboard",
        "scope": "read",
    }

    response = _create(client, staff["root"], **body)

    assert response.status_code == 201, response.text
    item = response.json()
    assert set(item) == ITEM_KEYS
    assert {k: item[k] for k in body} == body
    assert item["menu_name"] == "대시보드" and item["is_active"] is True
    assert (item["changed_by_login_id"], item["changed_by_display_name"]) == ("root01", "최고")
    assert item["changed_at"] == clock.now.strftime("%Y-%m-%d %H:%M:%S")
    assert KST_DATETIME.fullmatch(item["changed_at"])

    duplicate = _create(client, staff["root"], **body)
    assert duplicate.status_code == 409
    assert duplicate.json() == {
        "code": "DUPLICATE_DELEGATION",
        "message": "같은 위임이 이미 있습니다.",
    }


def test_super_admin_creates_delegation_for_middle_admin(
    client: TestClient, staff: dict[str, Tokens]
) -> None:
    """중간관리자에게 없는 기능(회원 삭제)도 최고관리자는 위임할 수 있다."""
    body = {
        "grantee_role": "mid_admin",
        "target_role": "admin",
        "menu_key": "admin_members",
        "scope": "delete",
    }

    created = _create(client, staff["root"], **body)
    assert created.status_code == 201, created.text
    assert _create(client, staff["root"], **body).status_code == 409
    # 이제 중간관리자가 일반 관리자의 회원 삭제 실행권을 바꿀 수 있다.
    assert (
        put_action(client, staff["mid"], "admin", "admin_members", "delete", True).status_code
        == 200
    )


def test_duplicate_even_when_existing_is_inactive(
    client: TestClient, staff: dict[str, Tokens]
) -> None:
    existing = _find(client, staff["root"], "admin", "user", "bins", "create")
    assert _patch(client, staff["root"], existing["id"], False).status_code == 200

    response = _create(
        client,
        staff["root"],
        grantee_role="admin",
        target_role="user",
        menu_key="bins",
        scope="create",
    )

    assert response.status_code == 409 and response.json()["code"] == "DUPLICATE_DELEGATION"


def test_middle_admin_creates_delegation_only_within_own_scope(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    _remove_default_delegation(client, db_session, staff["root"], "dashboard", "read")
    body = {
        "grantee_role": "admin",
        "target_role": "user",
        "menu_key": "dashboard",
        "scope": "read",
    }
    own = _find(client, staff["root"], "mid_admin", "user", "dashboard", "read")
    assert _patch(client, staff["root"], own["id"], False).status_code == 200
    before = permission_snapshot(db_session)

    outside = [
        _create(client, staff["mid"], **body),  # 자기 위임(같은 대상·메뉴·범위)이 꺼짐
        _create(client, staff["mid"], **{**body, "grantee_role": "mid_admin"}),  # 동급
        _create(client, staff["mid"], **{**body, "grantee_role": "super_admin"}),  # 상위
    ]
    for response in outside:
        assert (response.status_code, response.json()["code"]) == (403, "FORBIDDEN")
    assert permission_snapshot(db_session) == before

    assert _patch(client, staff["root"], own["id"], True).status_code == 200
    created = _create(client, staff["mid"], **body)
    assert created.status_code == 201, created.text
    assert created.json()["changed_by_login_id"] == "mid01"


def test_general_admin_cannot_create_or_change_delegations(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    own = _find(client, staff["root"], "admin", "user", "bins", "read")
    before = permission_snapshot(db_session)

    created = _create(
        client,
        staff["admin"],
        grantee_role="admin",
        target_role="user",
        menu_key="bins",
        scope="read",
    )
    changed = _patch(client, staff["admin"], own["id"], False)

    assert created.status_code == 403 and changed.status_code == 403
    assert permission_snapshot(db_session) == before
    # 조회는 read 권한으로 된다
    assert _search(client, staff["admin"])["total"] == 31


@pytest.mark.parametrize(
    ("body", "status", "code", "field"),
    [
        (
            {"grantee_role": "user", "target_role": "user"},
            400,
            "INVALID_DELEGATION",
            "grantee_role",
        ),
        (
            {"grantee_role": "admin", "target_role": "admin", "menu_key": "admin_bins"},
            400,
            "INVALID_DELEGATION",
            "target_role",
        ),
        (
            {"grantee_role": "admin", "target_role": "mid_admin", "menu_key": "admin_bins"},
            400,
            "INVALID_DELEGATION",
            "target_role",
        ),
        ({"menu_key": "admin_bins"}, 400, "MENU_AREA_MISMATCH", "menu_key"),
        ({"menu_key": "my_profile"}, 400, "MENU_FIXED", "menu_key"),
        ({"menu_key": "user_analysis"}, 400, "PARENT_MENU_NOT_ASSIGNABLE", "menu_key"),
        ({"scope": "delete"}, 400, "ACTION_NOT_AVAILABLE", "scope"),
        ({"scope": "fly"}, 400, "VALIDATION_ERROR", "scope"),
        ({"grantee_role": "boss"}, 400, "VALIDATION_ERROR", "grantee_role"),
        ({"menu_key": "nope"}, 404, "NOT_FOUND", "menu_key"),
        ({"grantee_role": "super_admin"}, 403, "FORBIDDEN", None),
    ],
)
def test_invalid_delegations_are_rejected(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    body: dict[str, str],
    status: int,
    code: str,
    field: str | None,
) -> None:
    base = {
        "grantee_role": "admin",
        "target_role": "user",
        "menu_key": "dashboard",
        "scope": "read",
    }
    before = permission_snapshot(db_session)

    response = _create(client, staff["root"], **{**base, **body})

    assert response.status_code == status, response.text
    assert response.json()["code"] == code
    assert response.json().get("field") == field
    assert permission_snapshot(db_session) == before


# ---- 유효 여부 변경과 K4 ----


def test_turning_off_middle_admin_delegation_blocks_next_change_but_keeps_past_changes(
    client: TestClient, db_session: Session, staff: dict[str, Tokens], clock: FakeClock
) -> None:
    # 위임이 유효할 때 중간관리자가 바꾼 권한
    assert (
        put_action(client, staff["mid"], "admin", "admin_members", "update", False).status_code
        == 200
    )
    assert put_access(client, staff["mid"], "user", "bins", False).status_code == 200

    update_scope = _find(client, staff["root"], "mid_admin", "admin", "admin_members", "update")
    bins_access = _find(client, staff["root"], "mid_admin", "user", "bins", "access")
    clock.advance(minutes=5)
    for item in (update_scope, bins_access):
        response = _patch(client, staff["root"], item["id"], False)
        assert response.status_code == 200
        body = response.json()
        assert body["is_active"] is False
        assert body["changed_by_login_id"] == "root01"
        assert body["changed_at"] == clock.now.strftime("%Y-%m-%d %H:%M:%S")

    before = permission_snapshot(db_session)
    for response in (
        put_action(client, staff["mid"], "admin", "admin_members", "update", True),
        put_access(client, staff["mid"], "user", "bins", True),
    ):
        assert response.status_code == 403
    assert permission_snapshot(db_session) == before
    # 이미 바꾼 권한은 그대로(K4)
    assert action_state(db_session, RoleCode.ADMIN, "admin_members", "update") is False
    assert access_state(db_session, RoleCode.USER, "bins") is False
    # 다른 위임 범위는 그대로 쓸 수 있다
    assert put_action(client, staff["mid"], "user", "bins", "create", False).status_code == 200

    assert _patch(client, staff["root"], update_scope["id"], True).status_code == 200
    assert (
        put_action(client, staff["mid"], "admin", "admin_members", "update", True).status_code
        == 200
    )


def test_middle_admin_toggles_general_admin_delegation_within_scope(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    admin_scope = _find(client, staff["root"], "admin", "user", "bins", "create")

    off = _patch(client, staff["mid"], admin_scope["id"], False)
    assert off.status_code == 200 and off.json()["changed_by_login_id"] == "mid01"
    assert put_action(client, staff["admin"], "user", "bins", "create", False).status_code == 403

    # 중간관리자 자신의 위임(동급)은 바꿀 수 없다.
    own = _find(client, staff["root"], "mid_admin", "user", "bins", "create")
    assert _patch(client, staff["mid"], own["id"], False).status_code == 403

    # 중간관리자의 같은 범위 위임이 꺼지면 일반 관리자 위임도 바꿀 수 없다.
    assert _patch(client, staff["root"], own["id"], False).status_code == 200
    assert _patch(client, staff["mid"], admin_scope["id"], True).status_code == 403


def test_same_value_patch_is_200_without_history(
    client: TestClient, db_session: Session, staff: dict[str, Tokens]
) -> None:
    item = _find(client, staff["root"], "admin", "user", "bins", "read")

    response = _patch(client, staff["root"], item["id"], True)

    assert response.status_code == 200 and response.json()["is_active"] is True
    assert response.json()["changed_by_login_id"] is None  # 시드 그대로
    assert histories(db_session) == []


def test_patch_unknown_or_malformed_id(client: TestClient, staff: dict[str, Tokens]) -> None:
    missing = _patch(client, staff["root"], "01890a5d-ac96-774b-bcce-b302099a8057", False)
    malformed = _patch(client, staff["root"], "not-a-uuid", False)

    assert missing.status_code == 404
    assert malformed.status_code == 400 and malformed.json()["field"] == "delegation_id"


# ---- 검색 ----


def test_search_pages_and_filters(client: TestClient, staff: dict[str, Tokens]) -> None:
    everything = _search(client, staff["root"])
    assert (everything["total"], everything["page"], everything["size"]) == (31, 1, 100)
    assert set(everything) == {"items", "total", "page", "size"}
    assert all(set(item) == ITEM_KEYS for item in everything["items"])
    # 위임받는 역할이 높은 것부터
    grantees = [item["grantee_role"] for item in everything["items"]]
    assert grantees == sorted(grantees, key=["mid_admin", "admin"].index)

    page = call(client, staff["root"], "POST", SEARCH, json={"page": 2, "size": 10}).json()
    assert (page["total"], page["page"], page["size"], len(page["items"])) == (31, 2, 10, 10)
    assert page["items"] == everything["items"][10:20]

    mid_to_admin = _search(client, staff["root"], grantee_role="mid_admin", target_role="admin")
    assert mid_to_admin["total"] == 21
    to_user = _search(client, staff["root"], target_role="user")
    assert to_user["total"] == 10
    bins = _search(client, staff["root"], menu_key="bins")
    assert bins["total"] == 6 and {i["menu_key"] for i in bins["items"]} == {"bins"}
    assert _search(client, staff["root"], is_active=False)["total"] == 0

    item = bins["items"][0]
    _patch(client, staff["root"], item["id"], False)
    inactive = _search(client, staff["root"], is_active=False)
    assert inactive["total"] == 1 and inactive["items"][0]["id"] == item["id"]
    assert _search(client, staff["root"], is_active=True)["total"] == 30
    assert _search(client, staff["root"], menu_key="nope")["total"] == 0


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"grantee_role": "boss"}, "grantee_role"),
        ({"page": 0}, "page"),
        ({"size": 101}, "size"),
        ({"extra": 1}, "extra"),
    ],
)
def test_search_validation(
    client: TestClient, staff: dict[str, Tokens], body: dict[str, Any], field: str
) -> None:
    response = call(client, staff["root"], "POST", SEARCH, json={"page": 1, "size": 10, **body})

    assert response.status_code == 400 and response.json()["field"] == field


def test_concurrent_duplicate_create_is_409(
    client: TestClient,
    db_session: Session,
    staff: dict[str, Tokens],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """중복 확인을 지난 사이 다른 요청이 같은 위임을 먼저 넣은 경우 고유 제약으로 409."""
    monkeypatch.setattr(permissions_repository, "find_delegation", lambda *a, **k: None)
    before = permission_snapshot(db_session)

    response = _create(
        client,
        staff["root"],
        grantee_role="admin",
        target_role="user",
        menu_key="bins",
        scope="read",
    )

    assert response.status_code == 409 and response.json()["code"] == "DUPLICATE_DELEGATION"
    assert permission_snapshot(db_session) == before
