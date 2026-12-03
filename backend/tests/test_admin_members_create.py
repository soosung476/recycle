"""관리자 신규 회원 등록(스토리 ④ AC-4): 201·user·관리자 등록·활성, 검증 400, 중복 409, 이력."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import MemberAction, RegistrationSource, RoleCode
from tests.admin_member_support import (
    MEMBERS,
    create_body,
    detail,
    histories_of,
    history_count,
    target,
)
from tests.auth_support import Tokens, login_response, reload_member
from tests.permission_support import call, login_as

PASSWORD_VALUE = "initial passphrase"


@pytest.fixture
def mid(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    """기본 시드에서 등록권이 있는 중간관리자 `mid01`."""
    return login_as(client, db_session, RoleCode.MIDDLE_ADMIN)


def _create(client: TestClient, tokens: Tokens, **overrides: Any):
    return call(client, tokens, "POST", MEMBERS, json=create_body(**overrides))


def test_create_registers_active_user_by_admin(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    response = _create(
        client,
        mid,
        login_id="  NewBie01 ",
        display_name="  새 회원 ",
        email=" NewBie@Example.COM ",
        phone="010 2222-3333",
    )

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["login_id"] == "newbie01"  # 가입과 같은 정규화
    assert body["display_name"] == "새 회원"
    assert body["email"] == "newbie@example.com"
    assert body["phone"] == "01022223333"
    assert (body["role"], body["registered_via"], body["status"]) == ("user", "admin", "active")
    assert (body["must_change_password"], body["locked"], body["manageable"]) == (
        False,
        False,
        True,
    )
    assert not {"password", "password_hash", "password_confirm"} & set(body)
    assert PASSWORD_VALUE not in response.text and "argon2" not in response.text

    member = reload_member(db_session, "newbie01")
    assert member.role.role_code is RoleCode.USER
    assert member.registration_source == RegistrationSource.ADMIN.value
    assert member.is_active is True and member.deleted_at is None
    assert member.password_hash.startswith("$argon2id$")
    assert detail(client, mid, member.id).json() == body


def test_created_member_can_log_in_as_user(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    assert _create(client, mid).status_code == 201

    response = login_response(client, "newbie01", PASSWORD_VALUE)

    assert response.status_code == 200, response.text
    assert response.json()["user"]["role"] == "user"


def test_create_records_history_with_actor(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    body = _create(client, mid).json()

    actor = reload_member(db_session, "mid01")
    [entry] = histories_of(db_session, reload_member(db_session, "newbie01").id)
    assert entry.action == MemberAction.ADMIN_CREATE.value
    assert entry.actor_member_id == actor.id
    assert entry.changed_fields is None
    assert str(entry.member_id) == body["id"]


@pytest.mark.parametrize(
    ("overrides", "field"),
    [
        ({"login_id": "ab"}, "login_id"),
        ({"login_id": "has.dot"}, "login_id"),
        ({"display_name": "   "}, "display_name"),
        ({"email": "not-an-email"}, "email"),
        ({"phone": "010-123"}, "phone"),
        ({"phone": "010123456789"}, "phone"),
        ({"password": "short", "password_confirm": "short"}, "password"),
        ({"password_confirm": "different passphrase"}, "password_confirm"),
        ({"role": "admin"}, "role"),  # 역할은 받지 않는다(늘 user)
    ],
)
def test_invalid_input_is_400_with_field(
    client: TestClient, db_session: Session, mid: Tokens, overrides: dict[str, Any], field: str
) -> None:
    before = history_count(db_session)

    response = _create(client, mid, **overrides)

    assert response.status_code == 400, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["field"] == field
    assert PASSWORD_VALUE not in response.text
    assert history_count(db_session) == before


@pytest.mark.parametrize(
    ("overrides", "code", "field"),
    [
        ({"login_id": "TAKEN01"}, "DUPLICATE_LOGIN_ID", "login_id"),
        ({"email": " Taken@Example.com "}, "DUPLICATE_EMAIL", "email"),
    ],
)
def test_duplicates_are_409_with_field(
    client: TestClient,
    db_session: Session,
    mid: Tokens,
    overrides: dict[str, Any],
    code: str,
    field: str,
) -> None:
    target(db_session, "taken01", email="taken@example.com")
    before = history_count(db_session)

    response = _create(client, mid, **overrides)

    assert response.status_code == 409, response.text
    assert response.json()["code"] == code
    assert response.json()["field"] == field
    assert history_count(db_session) == before
