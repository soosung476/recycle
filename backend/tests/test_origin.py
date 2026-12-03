"""출처 검사와 메서드 제한(AC-14, 명세 7.1 'CSRF 방어')."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.auth.models import LoginHistory
from app.members.models import Member
from tests.auth_support import (
    ALLOWED_ORIGIN,
    PASSWORD,
    FakeClock,
    login,
    make_member,
    reload_member,
    send,
    signup_body,
)

EVIL = "http://evil.example"
ORIGIN_NOT_ALLOWED = {"code": "ORIGIN_NOT_ALLOWED", "message": "허용되지 않은 출처의 요청입니다."}


def _count(db: Session, model: type) -> int:
    return int(db.scalar(select(func.count()).select_from(model)) or 0)


@pytest.mark.parametrize(
    "origin", [EVIL, "null", "http://localhost:5174", "https://localhost:5173"]
)
def test_signup_and_login_from_other_origin_are_rejected_before_processing(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock, origin: str
) -> None:
    make_member(db_session, "bob01")
    members_before = _count(db_session, Member)

    signup = send(
        client, "POST", "/api/v1/auth/signup", json=signup_body(), headers={"Origin": origin}
    )
    login = send(
        client,
        "POST",
        "/api/v1/auth/login",
        json={"login_id": "bob01", "password": PASSWORD},
        headers={"Origin": origin},
    )

    for response in (signup, login):
        assert response.status_code == 403
        assert response.json() == ORIGIN_NOT_ALLOWED
        assert "set-cookie" not in response.headers
        assert "access-control-allow-origin" not in response.headers
    assert _count(db_session, Member) == members_before
    assert _count(db_session, LoginHistory) == 0


def test_allowed_origin_and_no_origin_are_processed(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    signup = send(
        client,
        "POST",
        "/api/v1/auth/signup",
        json=signup_body(),
        headers={"Origin": ALLOWED_ORIGIN},
    )
    assert signup.status_code == 201
    assert signup.headers["access-control-allow-origin"] == ALLOWED_ORIGIN

    login_allowed = send(
        client,
        "POST",
        "/api/v1/auth/login",
        json={"login_id": "alice01", "password": PASSWORD},
        headers={"Origin": ALLOWED_ORIGIN},
    )
    assert login_allowed.status_code == 200
    assert login_allowed.headers["access-control-allow-credentials"] == "true"

    # Origin이 없는 비브라우저 요청은 통과한다.
    assert login(client, "alice01").access


def test_state_change_with_cookie_from_other_origin_is_rejected(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")

    patch = send(
        client,
        "PATCH",
        "/api/v1/me/profile",
        cookies=tokens.cookies(),
        json={"display_name": "해킹"},
        headers={"Origin": EVIL},
    )
    logout = send(
        client, "POST", "/api/v1/auth/logout", cookies=tokens.cookies(), headers={"Origin": EVIL}
    )
    delete = send(client, "DELETE", "/api/v1/me/profile", headers={"Origin": EVIL})

    for response in (patch, logout, delete):
        assert response.status_code == 403
        assert response.json() == ORIGIN_NOT_ALLOWED
    assert reload_member(db_session, "alice01").display_name == "앨리스"
    me = send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies())
    assert me.status_code == 200  # 로그아웃이 처리되지 않았다


def test_safe_method_from_other_origin_is_not_blocked_by_origin_check(
    client: TestClient, roles: None
) -> None:
    response = send(client, "GET", "/api/v1/health", headers={"Origin": EVIL})

    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/auth/login",
        "/api/v1/auth/admin-login",
        "/api/v1/auth/logout",
        "/api/v1/auth/refresh",
        "/api/v1/auth/signup",
        "/api/v1/auth/password/change-temporary",
        "/api/v1/me/password",
    ],
)
def test_state_changing_endpoints_reject_get(client: TestClient, path: str) -> None:
    response = send(client, "GET", path)

    assert response.status_code == 405
    assert response.json()["code"] == "METHOD_NOT_ALLOWED"
