"""회원 상세(스토리 ④ AC-3): 키·전체 연락처·잠금 여부, 없는·삭제된 회원 404, 잘못된 ID 400."""

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.ids import uuid7
from app.core.kst import now_kst
from app.members.constants import RoleCode
from tests.admin_member_support import (
    MEMBERS,
    delete,
    detail,
    history,
    issue_temporary_password,
    patch,
    put_role,
    put_status,
    set_member,
    soft_deleted,
    target,
)
from tests.auth_support import KST_DATETIME, PASSWORD, Tokens
from tests.permission_support import call, login_as

DETAIL_KEYS = {
    "id",
    "login_id",
    "display_name",
    "email",
    "phone",
    "role",
    "status",
    "registered_via",
    "created_at",
    "updated_at",
    "must_change_password",
    "locked",
    "manageable",
}
NOT_FOUND = {"code": "NOT_FOUND", "message": "회원을 찾을 수 없습니다."}


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def test_detail_has_every_key_and_full_contact(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(
        db_session,
        "alice01",
        display_name="앨리스",
        email="alice@example.com",
        phone="01012345678",
    )

    response = detail(client, root, member.id)

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == DETAIL_KEYS
    assert body["id"] == str(member.id)
    assert body["email"] == "alice@example.com"
    assert body["phone"] == "01012345678"
    assert (body["login_id"], body["display_name"]) == ("alice01", "앨리스")
    assert (body["role"], body["status"], body["registered_via"]) == ("user", "active", "self")
    assert body["must_change_password"] is False
    assert body["locked"] is False
    assert body["manageable"] is True
    assert KST_DATETIME.fullmatch(body["created_at"]) and KST_DATETIME.fullmatch(body["updated_at"])
    assert PASSWORD not in response.text and "argon2" not in response.text


def test_detail_shows_lock_inactive_and_manageability(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    target(db_session, "locked01", phone=None)
    locked = set_member(
        db_session,
        "locked01",
        failed_login_count=5,
        locked_until=now_kst() + timedelta(minutes=10),
        is_active=False,
        must_change_password=True,
    )
    expired = target(db_session, "expired1")
    set_member(db_session, "expired1", locked_until=now_kst() - timedelta(minutes=1))
    mid = target(db_session, "mid002", RoleCode.MIDDLE_ADMIN)

    body = detail(client, root, locked.id).json()
    assert (body["locked"], body["status"], body["must_change_password"]) == (
        True,
        "inactive",
        True,
    )
    assert body["phone"] is None
    assert detail(client, root, expired.id).json()["locked"] is False  # 잠금 시각이 지났다
    assert detail(client, root, mid.id).json()["manageable"] is True
    me = call(client, root, "POST", f"{MEMBERS}/search", json={"keyword": "root01"}).json()
    root_detail = detail(client, root, me["items"][0]["id"]).json()
    assert (root_detail["role"], root_detail["manageable"]) == ("super_admin", False)


def test_unknown_and_deleted_members_are_404(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    gone = target(db_session, "gone001")
    soft_deleted(db_session, "gone001", now_kst())
    unknown = uuid7()

    for member_id in (unknown, gone.id):
        assert detail(client, root, member_id).json() == NOT_FOUND
        assert detail(client, root, member_id).status_code == 404
        # 바꾸는 API도 404
        assert patch(client, root, member_id, display_name="x").status_code == 404
        assert put_status(client, root, member_id, "inactive").status_code == 404
        assert put_role(client, root, member_id, "admin").status_code == 404
        assert delete(client, root, member_id).status_code == 404
        assert issue_temporary_password(client, root, member_id).status_code == 404
    assert history(client, root, unknown).status_code == 404


@pytest.mark.parametrize("bad_id", ["not-a-uuid", "123", "0193e1d4-0000-7000-8000-00000000000"])
def test_malformed_member_id_is_400(client: TestClient, root: Tokens, bad_id: str) -> None:
    response = detail(client, root, bad_id)

    assert response.status_code == 400
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["field"] == "member_id"
    for method in ("PATCH", "DELETE"):
        other = call(
            client, root, method, f"{MEMBERS}/{bad_id}", json={} if method == "PATCH" else None
        )
        assert other.status_code == 400
        assert other.json()["field"] == "member_id"
