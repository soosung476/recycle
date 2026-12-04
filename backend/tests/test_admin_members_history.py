"""회원 이력 조회(스토리 ④ AC-11, E4): 작업마다 1건, 최신순, 작업자·KST 시각, 페이지."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.admin_member_support import (
    MEMBERS,
    create_body,
    delete,
    histories_of,
    history,
    history_url,
    issue_temporary_password,
    patch,
    put_role,
    put_status,
    search,
)
from tests.auth_support import KST_DATETIME, Tokens, reload_member
from tests.permission_support import call, login_as

ITEM_KEYS = {
    "id",
    "action",
    "changed_fields",
    "previous_role",
    "new_role",
    "changed_by_login_id",
    "changed_by_display_name",
    "changed_at",
    "added_zone_ids",  # 담당 구역 배정 이력(스토리 ⑤)에서만 값이 있다
    "removed_zone_ids",
}


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _every_action(client: TestClient, root: Tokens) -> str:
    """등록 -> 정보 수정 -> 비활성화 -> 역할 변경 -> 임시 비밀번호 -> 삭제. 회원 ID를 돌려준다."""
    created = call(client, root, "POST", MEMBERS, json=create_body())
    assert created.status_code == 201, created.text
    member_id = created.json()["id"]
    for response in (
        patch(client, root, member_id, display_name="고친 이름", email="fixed@example.com"),
        put_status(client, root, member_id, "inactive"),
        put_role(client, root, member_id, "admin"),
        issue_temporary_password(client, root, member_id),
        delete(client, root, member_id),
    ):
        assert response.status_code in {200, 204}, response.text
    return member_id


def test_every_action_is_recorded_once_and_listed_newest_first(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member_id = _every_action(client, root)

    response = history(client, root, member_id)  # 삭제된 회원의 이력도 조회한다

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["total"], body["page"], body["size"]) == (6, 1, 20)
    items: list[dict[str, Any]] = body["items"]
    assert [item["action"] for item in items] == [
        "delete",
        "issue_temporary_password",
        "change_role",
        "deactivate",
        "admin_update_profile",
        "admin_create",
    ]
    assert [item["changed_fields"] for item in items] == [
        [],
        ["password"],
        ["role"],
        ["status"],
        ["display_name", "email"],
        [],
    ]
    role_item = items[2]
    assert (role_item["previous_role"], role_item["new_role"]) == ("user", "admin")
    for item in items:
        assert set(item) == ITEM_KEYS
        assert item["changed_by_login_id"] == "root01"
        assert item["changed_by_display_name"] == "최고"
        assert KST_DATETIME.fullmatch(item["changed_at"])
        if item is not role_item:
            assert (item["previous_role"], item["new_role"]) == (None, None)
        assert (item["added_zone_ids"], item["removed_zone_ids"]) == ([], [])
    times = [item["changed_at"] for item in items]
    assert times == sorted(times, reverse=True)
    assert "fixed@example.com" not in response.text and "newbie@example.com" not in response.text

    stored = histories_of(db_session, reload_member(db_session, "newbie01").id)
    assert len(stored) == 6
    assert {h.actor_member_id for h in stored} == {reload_member(db_session, "root01").id}


def test_history_pages(client: TestClient, db_session: Session, root: Tokens) -> None:
    member_id = _every_action(client, root)

    first = history(client, root, member_id, page=1, size=4).json()
    second = history(client, root, member_id, page=2, size=4).json()

    assert (first["total"], len(first["items"]), second["total"], len(second["items"])) == (
        6,
        4,
        6,
        2,
    )
    assert [i["action"] for i in second["items"]] == ["admin_update_profile", "admin_create"]


def test_self_signup_history_has_the_member_as_actor(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member_id = search(client, root, keyword="root01").json()["items"][0]["id"]

    items = history(client, root, member_id).json()["items"]

    assert [(i["action"], i["changed_by_login_id"]) for i in items] == [("signup", "root01")]


@pytest.mark.parametrize(
    ("body", "field"), [({"size": 0}, "size"), ({"page": 0}, "page"), ({"x": 1}, "x")]
)
def test_invalid_history_body_is_400(
    client: TestClient, db_session: Session, root: Tokens, body: dict[str, Any], field: str
) -> None:
    member_id = reload_member(db_session, "root01").id

    response = call(client, root, "POST", history_url(member_id), json=body)

    assert response.status_code == 400
    assert response.json()["field"] == field
