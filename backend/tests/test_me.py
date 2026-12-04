"""내 정보 조회·수정(AC-11)과 비밀번호 변경(AC-12).

②-보정: `GET`·`PATCH /api/v1/me`의 MyProfile 응답(AC-6), `PUT /api/v1/me/password`(AC-7).
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import decrypt_pii, email_hmac
from app.members import repository as members_repository
from app.members.constants import RoleCode
from app.members.models import Member, MemberHistory
from tests.auth_support import (
    KST_DATETIME,
    PASSWORD,
    FakeClock,
    Tokens,
    login,
    login_response,
    make_member,
    reload_member,
    send,
    signup_body,
)

PROFILE = "/api/v1/me"
PASSWORD_URL = "/api/v1/me/password"
PROFILE_KEYS = {
    "login_id",
    "display_name",
    "email",
    "phone",
    "role",
    "status",
    "created_at",
    "registered_via",
}
NEW_PASSWORD = "brand new passphrase"


def _get(client: TestClient, tokens: Tokens, **kwargs: object):
    return send(client, "GET", PROFILE, cookies=tokens.cookies(refresh=False), **kwargs)


def _patch(client: TestClient, tokens: Tokens, body: dict[str, object]):
    return send(client, "PATCH", PROFILE, cookies=tokens.cookies(refresh=False), json=body)


def _change_password(client: TestClient, tokens: Tokens, **overrides: str):
    body = {
        "current_password": PASSWORD,
        "new_password": NEW_PASSWORD,
        "new_password_confirm": NEW_PASSWORD,
    }
    body.update(overrides)
    return send(client, "PUT", PASSWORD_URL, cookies=tokens.cookies(refresh=False), json=body)


def _histories(db: Session, member: Member) -> list[MemberHistory]:
    query = (
        select(MemberHistory)
        .where(MemberHistory.member_id == member.id)
        .order_by(MemberHistory.id)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


@pytest.fixture
def alice(db_session: Session, roles: None) -> Member:
    return make_member(
        db_session, "alice01", email="alice@example.com", phone="01012345678", display_name="앨리스"
    )


# ---- AC-11: 내 정보 ----


def test_profile_shows_full_contact_and_read_only_fields(
    client: TestClient, alice: Member, clock: FakeClock
) -> None:
    tokens = login(client, "alice01")

    response = _get(client, tokens)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == PROFILE_KEYS
    assert body == {
        "login_id": "alice01",
        "display_name": "앨리스",
        "email": "alice@example.com",
        "phone": "01012345678",
        "role": "user",
        "status": "active",
        "created_at": alice.created_at.strftime("%Y-%m-%d %H:%M:%S"),
        "registered_via": "self",
    }
    assert KST_DATETIME.fullmatch(body["created_at"])
    assert "password" not in response.text and "argon2" not in response.text
    assert str(alice.id) not in response.text


@pytest.mark.parametrize(
    ("role", "api_role"),
    [
        (RoleCode.SUPER_ADMIN, "super_admin"),
        (RoleCode.MIDDLE_ADMIN, "mid_admin"),
        (RoleCode.ADMIN, "admin"),
    ],
)
def test_profile_of_admin_registered_member_uses_lowercase_values(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    role: RoleCode,
    api_role: str,
) -> None:
    make_member(db_session, "manager01", role=role)  # 관리자 역할은 관리자 등록 경로로 만든다
    tokens = login(client, "manager01", admin=True)

    body = _get(client, tokens).json()

    assert (body["role"], body["registered_via"], body["status"], body["phone"]) == (
        api_role,
        "admin",
        "active",
        None,
    )


def test_profile_of_member_who_signed_up_directly(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    signup = send(
        client, "POST", "/api/v1/auth/signup", json=signup_body(login_id="Carol_01", phone=None)
    )
    assert signup.status_code == 201
    tokens = login(client, "carol_01")

    response = _get(client, tokens)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == PROFILE_KEYS
    assert body["login_id"] == "carol_01"
    assert (body["registered_via"], body["status"], body["role"], body["phone"]) == (
        "self",
        "active",
        "user",
        None,
    )


def test_old_profile_path_is_gone(client: TestClient, alice: Member, clock: FakeClock) -> None:
    tokens = login(client, "alice01")

    assert send(client, "GET", "/api/v1/me/profile", cookies=tokens.cookies()).status_code == 404
    patch = send(
        client,
        "PATCH",
        "/api/v1/me/profile",
        cookies=tokens.cookies(),
        json={"display_name": "x"},
    )
    assert patch.status_code == 404


def test_profile_ignores_attempts_to_target_other_member(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    other = make_member(db_session, "bob01")
    tokens = login(client, "alice01")

    by_query = _get(client, tokens, params={"member_id": str(other.id), "login_id": "bob01"})
    assert by_query.status_code == 200 and by_query.json()["login_id"] == "alice01"
    by_path = send(client, "GET", f"{PROFILE}/{other.id}", cookies=tokens.cookies())
    assert by_path.status_code == 404


def test_update_display_name_email_and_delete_phone(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    tokens = login(client, "alice01")

    response = _patch(client, tokens, {"display_name": "  새 이름 ", "email": " New@Example.COM "})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == PROFILE_KEYS
    assert (body["status"], body["registered_via"], body["role"]) == ("active", "self", "user")
    assert body["display_name"] == "새 이름"
    assert body["email"] == "new@example.com"
    assert body["phone"] == "01012345678"
    member = reload_member(db_session, "alice01")
    assert member.email_hash == email_hmac("new@example.com")
    assert decrypt_pii(member.email_encrypted) == "new@example.com"
    assert _get(client, tokens).json() == body  # 최신 값이 저장됨

    deleted = _patch(client, tokens, {"phone": None})
    assert deleted.status_code == 200 and deleted.json()["phone"] is None
    assert set(deleted.json()) == PROFILE_KEYS
    assert _get(client, tokens).json()["phone"] is None
    assert reload_member(db_session, "alice01").phone_encrypted is None

    added = _patch(client, tokens, {"phone": "010-9876-5432"})
    assert added.json()["phone"] == "01098765432"
    assert _patch(client, tokens, {"phone": ""}).json()["phone"] is None

    histories = _histories(db_session, member)
    assert [(h.action, h.changed_fields, h.actor_member_id) for h in histories] == [
        ("SIGNUP", None, member.id),
        ("UPDATE_PROFILE", "display_name,email", member.id),
        ("UPDATE_PROFILE", "phone", member.id),
        ("UPDATE_PROFILE", "phone", member.id),
        ("UPDATE_PROFILE", "phone", member.id),
    ]
    # 이력 행에는 이메일·휴대전화 값이 없다(암호문도 없음).
    for history in histories:
        row = " ".join(str(value) for value in vars(history).values())
        for value in ("alice@example.com", "new@example.com", "01012345678", "01098765432"):
            assert value not in row
        assert member.email_encrypted not in row


def test_email_of_other_member_is_409_and_nothing_changes(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    make_member(db_session, "bob01", email="bob@example.com")
    tokens = login(client, "alice01")

    response = _patch(client, tokens, {"display_name": "바뀌면 안 됨", "email": " BOB@example.com"})

    assert response.status_code == 409
    assert response.json() == {
        "code": "DUPLICATE_EMAIL",
        "message": "이미 사용 중인 이메일입니다.",
        "field": "email",
    }
    member = reload_member(db_session, "alice01")
    assert member.display_name == "앨리스"
    assert member.email_hash == email_hmac("alice@example.com")
    assert [h.action for h in _histories(db_session, member)] == ["SIGNUP"]


def test_email_unique_constraint_race_is_409(
    client: TestClient,
    db_session: Session,
    alice: Member,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    make_member(db_session, "bob01", email="bob@example.com")
    tokens = login(client, "alice01")
    monkeypatch.setattr(members_repository, "email_hash_exists", lambda *a, **k: False)

    response = _patch(client, tokens, {"email": "bob@example.com"})

    assert response.status_code == 409 and response.json()["field"] == "email"
    assert reload_member(db_session, "alice01").email_hash == email_hmac("alice@example.com")


def test_own_existing_email_is_allowed(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    tokens = login(client, "alice01")

    response = _patch(client, tokens, {"email": "  ALICE@example.com "})

    assert response.status_code == 200
    assert response.json()["email"] == "alice@example.com"
    # 바뀐 것이 없으면 이력을 남기지 않는다.
    assert [h.action for h in _histories(db_session, alice)] == ["SIGNUP"]


@pytest.mark.parametrize(
    "body, field",
    [
        ({"login_id": "hacker01"}, "login_id"),
        ({"role": "SUPER_ADMIN"}, "role"),
        ({"is_active": False}, "is_active"),
        ({"registration_source": "ADMIN"}, "registration_source"),
        ({"display_name": "괜찮은 이름", "login_id": "hacker01"}, "login_id"),
    ],
)
def test_read_only_fields_are_rejected_and_db_is_unchanged(
    client: TestClient,
    db_session: Session,
    alice: Member,
    clock: FakeClock,
    body: dict[str, object],
    field: str,
) -> None:
    tokens = login(client, "alice01")

    response = _patch(client, tokens, body)

    assert response.status_code == 400
    assert response.json()["field"] == field
    member = reload_member(db_session, "alice01")
    assert (member.login_id, member.display_name, member.is_active) == ("alice01", "앨리스", True)
    assert member.role.code == "USER" and member.registration_source == "SELF"


@pytest.mark.parametrize(
    "body, field",
    [
        ({"display_name": "   "}, "display_name"),
        ({"display_name": None}, "display_name"),
        ({"email": "not-an-email"}, "email"),
        ({"email": None}, "email"),
        ({"phone": "010123456"}, "phone"),
        ({"phone": "010123456789"}, "phone"),
    ],
)
def test_profile_input_is_validated_like_signup(
    client: TestClient,
    db_session: Session,
    alice: Member,
    clock: FakeClock,
    body: dict[str, object],
    field: str,
) -> None:
    tokens = login(client, "alice01")

    response = _patch(client, tokens, body)

    assert response.status_code == 400
    assert response.json()["field"] == field
    assert _get(client, tokens).json()["phone"] == "01012345678"


def test_full_profile_patch_like_frontend_form(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    """프런트엔드는 세 항목을 모두 보낸다(휴대전화를 비우면 null)."""
    tokens = login(client, "alice01")

    response = _patch(
        client, tokens, {"display_name": "앨리스", "email": "alice@example.com", "phone": None}
    )

    assert response.status_code == 200
    assert response.json()["phone"] is None
    assert reload_member(db_session, "alice01").phone_encrypted is None


def test_me_endpoints_require_login(client: TestClient, roles: None, clock: FakeClock) -> None:
    assert send(client, "GET", PROFILE).status_code == 401
    assert send(client, "PATCH", PROFILE, json={"display_name": "x"}).status_code == 401
    unauth = send(
        client,
        "PUT",
        PASSWORD_URL,
        json={
            "current_password": PASSWORD,
            "new_password": NEW_PASSWORD,
            "new_password_confirm": NEW_PASSWORD,
        },
    )
    assert unauth.status_code == 401


# ---- AC-12: 비밀번호 변경 ----


@pytest.mark.parametrize(
    "overrides, code, field",
    [
        ({"current_password": "not my password"}, "CURRENT_PASSWORD_MISMATCH", "current_password"),
        (
            {"new_password": "p" * 11, "new_password_confirm": "p" * 11},
            "VALIDATION_ERROR",
            "new_password",
        ),
        (
            {"new_password": "p" * 129, "new_password_confirm": "p" * 129},
            "VALIDATION_ERROR",
            "new_password",
        ),
        ({"new_password_confirm": NEW_PASSWORD + "x"}, "VALIDATION_ERROR", "new_password_confirm"),
    ],
)
def test_password_change_errors_keep_old_password(
    client: TestClient,
    db_session: Session,
    alice: Member,
    clock: FakeClock,
    overrides: dict[str, str],
    code: str,
    field: str,
) -> None:
    tokens = login(client, "alice01")
    old_hash = reload_member(db_session, "alice01").password_hash

    response = _change_password(client, tokens, **overrides)

    assert response.status_code == 400
    assert response.json()["code"] == code and response.json()["field"] == field
    for secret in (PASSWORD, NEW_PASSWORD, *overrides.values()):
        assert secret not in response.text
    assert reload_member(db_session, "alice01").password_hash == old_hash
    assert login_response(client, "alice01").status_code == 200


def test_password_change_keeps_other_sessions(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    other_device = login(client, "alice01")
    tokens = login(client, "alice01")

    response = _change_password(client, tokens)

    assert response.status_code == 204
    member = reload_member(db_session, "alice01")
    assert member.password_hash.startswith("$argon2id$")
    assert login_response(client, "alice01", PASSWORD).status_code == 401
    assert login_response(client, "alice01", NEW_PASSWORD).status_code == 200
    # 변경 전 다른 묶음과 현재 묶음 모두 유지된다(A12).
    assert send(client, "GET", PROFILE, cookies=other_device.cookies()).status_code == 200
    assert send(client, "GET", PROFILE, cookies=tokens.cookies()).status_code == 200
    histories = _histories(db_session, member)
    assert (histories[-1].action, histories[-1].changed_fields) == ("CHANGE_PASSWORD", "password")


def test_password_change_success_is_204_without_body(
    client: TestClient, alice: Member, clock: FakeClock
) -> None:
    tokens = login(client, "alice01")

    response = _change_password(client, tokens)

    assert response.status_code == 204 and response.content == b""
    assert "set-cookie" not in response.headers


def test_password_change_mismatch_body(client: TestClient, alice: Member, clock: FakeClock) -> None:
    tokens = login(client, "alice01")

    response = _change_password(client, tokens, current_password="not my password")

    assert response.status_code == 400
    assert response.json() == {
        "code": "CURRENT_PASSWORD_MISMATCH",
        "message": "현재 비밀번호가 올바르지 않습니다.",
        "field": "current_password",
    }


def test_password_change_with_post_is_405(
    client: TestClient, db_session: Session, alice: Member, clock: FakeClock
) -> None:
    tokens = login(client, "alice01")
    old_hash = reload_member(db_session, "alice01").password_hash
    body = {
        "current_password": PASSWORD,
        "new_password": NEW_PASSWORD,
        "new_password_confirm": NEW_PASSWORD,
    }

    response = send(client, "POST", PASSWORD_URL, cookies=tokens.cookies(), json=body)

    assert response.status_code == 405
    assert response.json()["code"] == "METHOD_NOT_ALLOWED"
    assert reload_member(db_session, "alice01").password_hash == old_hash
