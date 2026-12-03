"""로그인·쿠키·잠금·로그인 화면 분리(AC-5·AC-6·AC-7)."""

from collections.abc import Iterator
from datetime import timedelta

import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.models import LoginHistory, RefreshToken, RefreshTokenFamily
from app.auth.tokens import hash_refresh_token, kst_epoch
from app.core.config import get_settings
from app.members.constants import RoleCode
from tests.auth_support import (
    CLIENT_IP,
    PASSWORD,
    FakeClock,
    login_response,
    make_member,
    reload_member,
    send,
    set_cookies,
)

LOGIN_FAILED = {
    "code": "LOGIN_FAILED",
    "message": "아이디 또는 비밀번호를 확인하세요. 같은 아이디로 5회 연속 실패하면 15분 동안 "
    "로그인할 수 없습니다.",
}


@pytest.fixture
def ip_client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, client=(CLIENT_IP, 50000)) as test_client:
        yield test_client


def _history(db: Session, login_id: str) -> list[LoginHistory]:
    query = select(LoginHistory).where(LoginHistory.login_id == login_id).order_by(LoginHistory.id)
    return list(db.scalars(query))


# ---- AC-5: 로그인 성공 ----


def test_user_login_sets_http_only_cookies_and_records_history(
    ip_client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    member = make_member(db_session, "alice01", display_name="앨리스")

    response = login_response(ip_client, "alice01")

    assert response.status_code == 200
    assert response.json() == {
        "id": str(member.id),
        "login_id": "alice01",
        "display_name": "앨리스",
        "role": {"code": "USER", "name": "사용자"},
        "must_change_password": False,
    }
    cookies = set_cookies(response)
    assert set(cookies) == {"access_token", "refresh_token"}
    access, refresh = cookies["access_token"], cookies["refresh_token"]
    assert access.attrs == {"httponly": "", "max-age": "28800", "path": "/api", "samesite": "Lax"}
    assert "HttpOnly" in access.raw and "SameSite=Lax" in access.raw
    assert refresh.attrs["path"] == "/api/v1/auth"
    assert refresh.attrs["samesite"] == "Lax" and "httponly" in refresh.attrs
    assert 0 < int(refresh.attrs["max-age"]) <= 86400
    for cookie in (access, refresh):
        assert "secure" not in cookie.attrs and "domain" not in cookie.attrs
        assert cookie.value and cookie.value not in response.text  # 토큰은 본문에 없다

    # 액세스 토큰: sub=회원, sid=묶음, exp=로그인+8시간
    claims = jwt.decode(
        access.value,
        get_settings().jwt_secret_key.get_secret_value(),
        algorithms=["HS256"],
        options={"verify_exp": False, "verify_iat": False},
    )
    family = db_session.scalar(
        select(RefreshTokenFamily).where(RefreshTokenFamily.member_id == member.id)
    )
    assert family is not None
    assert claims["sub"] == str(member.id) and claims["sid"] == str(family.id)
    assert claims["exp"] == kst_epoch(clock.now + timedelta(hours=8))
    assert family.logged_in_at == clock.now
    assert family.expires_at == clock.now + timedelta(hours=24)
    # 리프레시 토큰은 해시만 저장한다.
    stored = db_session.scalars(
        select(RefreshToken).where(RefreshToken.family_id == family.id)
    ).all()
    assert [row.token_hash for row in stored] == [hash_refresh_token(refresh.value)]
    assert stored[0].expires_at == family.expires_at

    [history] = _history(db_session, "alice01")
    assert history.result == "SUCCESS"
    assert history.member_id == member.id
    assert history.ip_address == CLIENT_IP
    assert history.attempted_at == clock.now


def test_login_id_is_case_insensitive_and_trimmed(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")

    assert login_response(client, "  ALICE01 ").status_code == 200
    assert _history(db_session, "alice01")[0].result == "SUCCESS"


@pytest.mark.parametrize(
    "login_id",
    ["alic\u00e901", "AL\u0130CE01", "\uff41lice01", "alice01\u200b"],
    ids=["accent", "dotted-capital-i", "fullwidth", "zero-width-space"],
)
def test_login_id_outside_signup_rules_is_unknown_even_if_collation_matches(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock, login_id: str
) -> None:
    """DB 콜레이션이 alice01과 같게 보는 비ASCII 아이디도 맞는 비밀번호로 로그인되지 않는다."""
    make_member(db_session, "alice01")

    response = login_response(client, login_id)

    assert response.status_code == 401 and response.json() == LOGIN_FAILED
    assert "set-cookie" not in response.headers
    [history] = db_session.scalars(select(LoginHistory)).all()
    assert (history.result, history.member_id) == ("UNKNOWN_LOGIN_ID", None)
    assert reload_member(db_session, "alice01").failed_login_count == 0


# ---- AC-6: 로그인 실패 ----


def test_all_login_failures_share_one_401_code_and_message(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    inactive = make_member(db_session, "inactive01")
    inactive.is_active = False
    deleted = make_member(db_session, "deleted01")
    deleted.soft_delete()
    db_session.commit()

    attempts = {
        "nobody01": PASSWORD,  # 없는 아이디
        "alice01": PASSWORD + "x",  # 틀린 비밀번호
        "inactive01": PASSWORD,  # 비활성(비밀번호는 맞음)
        "deleted01": PASSWORD,  # 삭제(비밀번호는 맞음)
    }
    bodies = []
    for login_id, password in attempts.items():
        response = login_response(client, login_id, password)
        assert response.status_code == 401
        assert "set-cookie" not in response.headers
        bodies.append(response.json())

    assert bodies == [LOGIN_FAILED] * 4
    assert [_history(db_session, login_id)[0].result for login_id in attempts] == [
        "UNKNOWN_LOGIN_ID",
        "WRONG_PASSWORD",
        "INACTIVE",
        "DELETED",
    ]
    assert _history(db_session, "nobody01")[0].member_id is None


def test_five_failures_lock_for_15_minutes_then_login_succeeds(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    locked_at = clock.now

    for _ in range(5):
        assert login_response(client, "alice01", "wrong password!!").json() == LOGIN_FAILED
    member = reload_member(db_session, "alice01")
    assert member.failed_login_count == 5
    assert member.locked_until == locked_at + timedelta(minutes=15)

    # 잠금 중에는 맞는 비밀번호도 같은 401이고 잠금이 늘지 않는다.
    response = login_response(client, "alice01")
    assert response.status_code == 401 and response.json() == LOGIN_FAILED
    clock.advance(minutes=14, seconds=59)
    assert login_response(client, "alice01").status_code == 401
    assert reload_member(db_session, "alice01").locked_until == locked_at + timedelta(minutes=15)

    clock.advance(seconds=1)  # 잠금 15분 경과
    assert login_response(client, "alice01").status_code == 200
    member = reload_member(db_session, "alice01")
    assert member.failed_login_count == 0 and member.locked_until is None

    results = [row.result for row in _history(db_session, "alice01")]
    assert results == ["WRONG_PASSWORD"] * 5 + ["LOCKED", "LOCKED", "SUCCESS"]


def test_failure_count_restarts_from_zero_after_lock_expires(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    for _ in range(5):
        login_response(client, "alice01", "wrong password!!")
    clock.advance(minutes=15)

    assert login_response(client, "alice01", "wrong password!!").status_code == 401

    member = reload_member(db_session, "alice01")
    assert member.failed_login_count == 1 and member.locked_until is None
    assert login_response(client, "alice01").status_code == 200


def test_success_after_four_failures_resets_count(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    for _ in range(4):
        login_response(client, "alice01", "wrong password!!")
    assert reload_member(db_session, "alice01").failed_login_count == 4

    assert login_response(client, "alice01").status_code == 200

    member = reload_member(db_session, "alice01")
    assert member.failed_login_count == 0 and member.locked_until is None
    # 다시 4회 틀려도 잠기지 않는다(0부터 다시 셈).
    for _ in range(4):
        login_response(client, "alice01", "wrong password!!")
    assert login_response(client, "alice01").status_code == 200
    assert len(_history(db_session, "alice01")) == 10


def test_unknown_login_id_does_not_lock_anything(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    for _ in range(6):
        assert login_response(client, "ghost01").json() == LOGIN_FAILED
    assert [row.result for row in _history(db_session, "ghost01")] == ["UNKNOWN_LOGIN_ID"] * 6


@pytest.mark.parametrize(
    "body",
    [{}, {"login_id": "alice01"}, {"login_id": "", "password": PASSWORD}],
)
def test_login_input_errors_are_400(
    client: TestClient, db_session: Session, roles: None, body: dict[str, str]
) -> None:
    response = send(client, "POST", "/api/v1/auth/login", json=body)
    assert response.status_code == 400
    assert response.json()["code"] == "VALIDATION_ERROR"


# ---- AC-7: 로그인 화면 분리 ----


def test_user_on_admin_login_is_403_without_cookies_or_failure_count(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    login_response(client, "alice01", "wrong password!!")  # 실패 1회

    response = login_response(client, "alice01", admin=True)

    assert response.status_code == 403
    assert response.json() == {
        "code": "LOGIN_PORTAL_MISMATCH",
        "message": "사용자 계정은 사용자 로그인 화면에서 로그인하세요.",
    }
    assert "set-cookie" not in response.headers
    assert reload_member(db_session, "alice01").failed_login_count == 1
    assert _history(db_session, "alice01")[-1].result == "PORTAL_MISMATCH"
    assert db_session.scalar(select(RefreshTokenFamily)) is None


def test_super_admin_must_use_admin_login(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "root01", role=RoleCode.SUPER_ADMIN)

    response = login_response(client, "root01")

    assert response.status_code == 403
    assert response.json() == {
        "code": "LOGIN_PORTAL_MISMATCH",
        "message": "관리자 계정은 관리자 로그인 화면에서 로그인하세요.",
    }
    assert "set-cookie" not in response.headers
    assert reload_member(db_session, "root01").failed_login_count == 0

    admin = login_response(client, "root01", admin=True)
    assert admin.status_code == 200
    assert admin.json()["role"] == {"code": "SUPER_ADMIN", "name": "최고관리자"}
    assert set(set_cookies(admin)) == {"access_token", "refresh_token"}


@pytest.mark.parametrize("role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_other_admin_roles_use_admin_login(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock, role: RoleCode
) -> None:
    make_member(db_session, "manager01", role=role)

    assert login_response(client, "manager01").status_code == 403
    assert login_response(client, "manager01", admin=True).status_code == 200


def test_wrong_password_on_other_portal_is_plain_login_failure(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """비밀번호가 틀리면 화면이 달라도 401이다(화면 불일치로 계정 존재를 드러내지 않음)."""
    make_member(db_session, "alice01")

    response = login_response(client, "alice01", "wrong password!!", admin=True)

    assert response.status_code == 401 and response.json() == LOGIN_FAILED
    assert reload_member(db_session, "alice01").failed_login_count == 1
