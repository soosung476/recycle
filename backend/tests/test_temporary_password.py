"""임시 비밀번호 후 강제 변경 흐름(AC-13)."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.members.models import Member, MemberHistory
from tests.auth_support import (
    PASSWORD,
    FakeClock,
    Tokens,
    login_response,
    make_member,
    reload_member,
    send,
    set_cookies,
    tokens_from,
)

CHANGE = "/api/v1/auth/password/change-temporary"
NEW_PASSWORD = "my own new passphrase"
REQUIRED = {
    "code": "PASSWORD_CHANGE_REQUIRED",
    "message": "임시 비밀번호를 새 비밀번호로 변경한 뒤 이용할 수 있습니다.",
}


@pytest.fixture
def temp_member(db_session: Session, roles: None) -> Member:
    return make_member(db_session, "alice01", must_change_password=True)


def _change(
    client: TestClient, tokens: Tokens, new: str = NEW_PASSWORD, confirm: str | None = None
):
    body = {"new_password": new, "new_password_confirm": new if confirm is None else confirm}
    return send(client, "POST", CHANGE, cookies=tokens.cookies(), json=body)


def test_flagged_member_can_login_but_only_reach_allowed_apis(
    client: TestClient, db_session: Session, temp_member: Member, clock: FakeClock
) -> None:
    response = login_response(client, "alice01")

    assert response.status_code == 200
    assert response.json()["must_change_password"] is True
    tokens = tokens_from(response)

    me = send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies())
    assert me.status_code == 200 and me.json()["must_change_password"] is True

    blocked = [
        send(client, "GET", "/api/v1/me/profile", cookies=tokens.cookies()),
        send(client, "PATCH", "/api/v1/me/profile", cookies=tokens.cookies(), json={}),
        send(
            client,
            "POST",
            "/api/v1/me/password",
            cookies=tokens.cookies(),
            json={
                "current_password": PASSWORD,
                "new_password": NEW_PASSWORD,
                "new_password_confirm": NEW_PASSWORD,
            },
        ),
    ]
    for result in blocked:
        assert result.status_code == 403
        assert result.json() == REQUIRED

    # 갱신·로그아웃은 쓸 수 있다.
    refreshed = send(client, "POST", "/api/v1/auth/refresh", cookies=tokens.cookies())
    assert refreshed.status_code == 204
    logout = send(client, "POST", "/api/v1/auth/logout", cookies=tokens_from(refreshed).cookies())
    assert logout.status_code == 204


def test_change_temporary_password_then_login_again(
    client: TestClient, db_session: Session, temp_member: Member, clock: FakeClock
) -> None:
    tokens = tokens_from(login_response(client, "alice01"))

    response = _change(client, tokens)

    assert response.status_code == 204
    cookies = set_cookies(response)
    assert cookies["access_token"].value == "" and cookies["access_token"].attrs["max-age"] == "0"
    assert cookies["access_token"].attrs["path"] == "/api"
    assert cookies["refresh_token"].value == "" and cookies["refresh_token"].attrs["max-age"] == "0"
    assert cookies["refresh_token"].attrs["path"] == "/api/v1/auth"

    member = reload_member(db_session, "alice01")
    assert member.must_change_password is False
    assert member.password_hash.startswith("$argon2id$")
    history = db_session.scalars(
        select(MemberHistory).where(MemberHistory.member_id == member.id).order_by(MemberHistory.id)
    ).all()
    assert (history[-1].action, history[-1].changed_fields) == (
        "CHANGE_TEMPORARY_PASSWORD",
        "password",
    )

    # 현재 묶음이 폐기되어 이전 쿠키는 401이다.
    assert send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies()).status_code == 401
    assert send(client, "POST", "/api/v1/auth/refresh", cookies=tokens.cookies()).status_code == 401

    assert login_response(client, "alice01", PASSWORD).status_code == 401
    relogin = login_response(client, "alice01", NEW_PASSWORD)
    assert relogin.status_code == 200 and relogin.json()["must_change_password"] is False
    profile = send(client, "GET", "/api/v1/me/profile", cookies=tokens_from(relogin).cookies())
    assert profile.status_code == 200


@pytest.mark.parametrize(
    "new, confirm, field",
    [
        ("p" * 11, None, "new_password"),
        (NEW_PASSWORD, NEW_PASSWORD + "x", "new_password_confirm"),
        (PASSWORD, None, "new_password"),  # 임시 비밀번호를 그대로 쓰면 안 됨
    ],
)
def test_change_temporary_password_validation(
    client: TestClient,
    db_session: Session,
    temp_member: Member,
    clock: FakeClock,
    new: str,
    confirm: str | None,
    field: str,
) -> None:
    tokens = tokens_from(login_response(client, "alice01"))
    old_hash = reload_member(db_session, "alice01").password_hash

    response = _change(client, tokens, new, confirm)

    assert response.status_code == 400
    assert response.json()["field"] == field
    assert new not in response.text
    member = reload_member(db_session, "alice01")
    assert member.must_change_password is True and member.password_hash == old_hash
    assert send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies()).status_code == 200


def test_change_temporary_password_requires_flag_and_login(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "bob01")
    tokens = tokens_from(login_response(client, "bob01"))
    old_hash = reload_member(db_session, "bob01").password_hash

    response = _change(client, tokens)

    assert response.status_code == 403
    assert response.json()["code"] == "PASSWORD_CHANGE_NOT_REQUIRED"
    assert reload_member(db_session, "bob01").password_hash == old_hash
    assert send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies()).status_code == 200

    body = {"new_password": NEW_PASSWORD, "new_password_confirm": NEW_PASSWORD}
    assert send(client, "POST", CHANGE, json=body).status_code == 401
