"""임시 비밀번호 후 강제 변경 흐름(스토리 ② AC-13, ②-보정 AC-8·AC-9)."""

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.constants import PASSWORD_CHANGE_ALLOWED_APIS
from app.auth.dependencies import allowed_during_password_change
from app.members.models import Member, MemberHistory
from tests.auth_support import (
    PASSWORD,
    FakeClock,
    Tokens,
    kst_text_of_exp,
    login_response,
    make_member,
    reload_member,
    send,
    set_cookies,
    tokens_from,
)

CHANGE = "/api/v1/me/password/temporary"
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
    """브라우저처럼 액세스 쿠키만 보낸다(리프레시 쿠키 Path는 `/api/v1/auth`)."""
    body = {"new_password": new, "new_password_confirm": new if confirm is None else confirm}
    return send(client, "PUT", CHANGE, cookies=tokens.cookies(refresh=False), json=body)


# ---- AC-9: 변경 필요 상태에서 허용하는 보호 API ----


def test_allowlist_is_exactly_the_contract_and_every_entry_is_a_real_route(app: FastAPI) -> None:
    assert {
        ("GET", "/api/v1/auth/me"),
        ("GET", "/api/v1/auth/permissions"),  # 스토리 ③: 이때는 빈 메뉴 목록
        ("POST", "/api/v1/auth/refresh"),
        ("POST", "/api/v1/auth/logout"),
        ("PUT", "/api/v1/me/password/temporary"),
    } == PASSWORD_CHANGE_ALLOWED_APIS
    paths = app.openapi()["paths"]
    for method, path in PASSWORD_CHANGE_ALLOWED_APIS:
        assert method.lower() in paths.get(path, {}), (method, path)


def test_flagged_member_can_login_but_only_reach_allowed_apis(
    client: TestClient, db_session: Session, temp_member: Member, clock: FakeClock
) -> None:
    response = login_response(client, "alice01")

    assert response.status_code == 200
    assert response.json()["user"]["must_change_password"] is True
    tokens = tokens_from(response)

    me = send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies())
    assert me.status_code == 200 and me.json()["user"]["must_change_password"] is True

    blocked = [
        send(client, "GET", "/api/v1/me", cookies=tokens.cookies()),
        send(client, "PATCH", "/api/v1/me", cookies=tokens.cookies(), json={}),
        send(
            client,
            "PUT",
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
    assert refreshed.status_code == 200
    renewed = tokens_from(refreshed)
    assert refreshed.json() == {"access_expires_at": kst_text_of_exp(renewed.access)}
    logout = send(client, "POST", "/api/v1/auth/logout", cookies=renewed.cookies())
    assert logout.status_code == 204


def test_every_other_protected_api_is_blocked_for_flagged_member(
    app: FastAPI, client: TestClient, temp_member: Member, clock: FakeClock
) -> None:
    """액세스 토큰 쿠키를 쓰는 모든 API 중 허용 목록 밖은 403(앞으로 추가되는 API 포함)."""
    tokens = tokens_from(login_response(client, "alice01"))
    checked: list[tuple[str, str]] = []

    for path, item in app.openapi()["paths"].items():
        for method, operation in item.items():
            key = (method.upper(), path)
            if "security" not in operation or key in PASSWORD_CHANGE_ALLOWED_APIS:
                continue
            kwargs = {} if method == "get" else {"json": {}}
            response = send(client, method.upper(), path, cookies=tokens.cookies(), **kwargs)
            assert response.status_code == 403, key
            assert response.json() == REQUIRED, key
            checked.append(key)

    assert {("GET", "/api/v1/me"), ("PATCH", "/api/v1/me"), ("PUT", "/api/v1/me/password")} <= set(
        checked
    )


@pytest.mark.parametrize(
    ("method", "path", "allowed"),
    [
        ("GET", "/api/v1/auth/me", True),
        ("GET", "/api/v1/auth/permissions", True),
        ("POST", "/api/v1/auth/refresh", True),
        ("POST", "/api/v1/auth/logout", True),
        ("PUT", "/api/v1/me/password/temporary", True),
        ("GET", "/api/v1/auth/me/", False),  # 끝 `/`
        ("POST", "/api/v1/auth/me", False),  # 메서드가 다름
        ("GET", "/api/v1/me", False),
        ("PATCH", "/api/v1/me", False),
        ("PUT", "/api/v1/me/password", False),
        ("PUT", "/api/v1/me/password/temporary/x", False),
    ],
)
def test_allowlist_check_needs_same_method_and_exact_path(
    method: str, path: str, allowed: bool
) -> None:
    request = Request({"type": "http", "method": method, "path": path, "headers": []})

    assert allowed_during_password_change(request) is allowed


# ---- AC-8: 임시 비밀번호 변경 ----


def test_change_temporary_password_then_login_again(
    client: TestClient, db_session: Session, temp_member: Member, clock: FakeClock
) -> None:
    tokens = tokens_from(login_response(client, "alice01"))

    response = _change(client, tokens)

    assert response.status_code == 204
    assert response.content == b""
    cookies = set_cookies(response)
    assert set(cookies) == {"access_token", "refresh_token"}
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
    # 프런트엔드가 이어서 로그아웃을 불러도 204다.
    logout = send(client, "POST", "/api/v1/auth/logout", cookies=tokens.cookies())
    assert logout.status_code == 204

    assert login_response(client, "alice01", PASSWORD).status_code == 401
    relogin = login_response(client, "alice01", NEW_PASSWORD)
    assert relogin.status_code == 200 and relogin.json()["user"]["must_change_password"] is False
    profile = send(client, "GET", "/api/v1/me", cookies=tokens_from(relogin).cookies())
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
    assert "set-cookie" not in response.headers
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
    assert response.json() == {
        "code": "PASSWORD_CHANGE_NOT_REQUIRED",
        "message": "임시 비밀번호 변경 대상이 아닙니다. 내 정보에서 비밀번호를 변경하세요.",
    }
    assert "set-cookie" not in response.headers
    assert reload_member(db_session, "bob01").password_hash == old_hash
    assert send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies()).status_code == 200

    body = {"new_password": NEW_PASSWORD, "new_password_confirm": NEW_PASSWORD}
    assert send(client, "PUT", CHANGE, json=body).status_code == 401


def test_old_temporary_password_path_is_gone(
    client: TestClient, db_session: Session, temp_member: Member, clock: FakeClock
) -> None:
    tokens = tokens_from(login_response(client, "alice01"))
    body = {"new_password": NEW_PASSWORD, "new_password_confirm": NEW_PASSWORD}

    response = send(
        client,
        "POST",
        "/api/v1/auth/password/change-temporary",
        cookies=tokens.cookies(),
        json=body,
    )

    assert response.status_code == 404
    assert reload_member(db_session, "alice01").must_change_password is True
