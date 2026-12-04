"""로그인·쿠키·잠금·로그인 영역 분리(스토리 ② AC-5·AC-6·AC-7, ②-보정 AC-1·AC-2·AC-4)."""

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
    ADMIN_LOGIN,
    CLIENT_IP,
    INVALID_CREDENTIALS,
    KST_DATETIME,
    PASSWORD,
    USER_LOGIN,
    FakeClock,
    access_exp,
    kst_text_of_exp,
    login_response,
    make_member,
    reload_member,
    send,
    set_cookies,
    tokens_from,
)

ADMIN_ROLES = [RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN]
API_ROLE_VALUES = {
    RoleCode.SUPER_ADMIN: "super_admin",
    RoleCode.MIDDLE_ADMIN: "mid_admin",
    RoleCode.ADMIN: "admin",
    RoleCode.USER: "user",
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
        "user": {
            "id": str(member.id),
            "login_id": "alice01",
            "display_name": "앨리스",
            "role": "user",
            "must_change_password": False,
        },
        "access_expires_at": (clock.now + timedelta(hours=8)).strftime("%Y-%m-%d %H:%M:%S"),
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

    assert response.status_code == 401 and response.json() == INVALID_CREDENTIALS
    assert "set-cookie" not in response.headers
    [history] = db_session.scalars(select(LoginHistory)).all()
    assert (history.result, history.member_id) == ("UNKNOWN_LOGIN_ID", None)
    assert reload_member(db_session, "alice01").failed_login_count == 0


# ---- AC-6(②)·AC-1(②-보정): 로그인 실패 ----


def test_all_login_failures_share_one_401_code_and_message(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """없는 아이디·틀린 비밀번호·잠김(맞는 비밀번호)·비활성·삭제 계정 모두 같은 401 본문이다."""
    make_member(db_session, "alice01")
    make_member(db_session, "locked01")
    for _ in range(5):  # 5회 실패로 잠금
        assert login_response(client, "locked01", "wrong password!!").status_code == 401
    assert reload_member(db_session, "locked01").locked_until is not None
    inactive = make_member(db_session, "inactive01")
    inactive.is_active = False
    deleted = make_member(db_session, "deleted01")
    deleted.soft_delete()
    db_session.commit()

    attempts = {
        "nobody01": PASSWORD,  # 없는 아이디
        "alice01": PASSWORD + "x",  # 틀린 비밀번호
        "locked01": PASSWORD,  # 잠김(비밀번호는 맞음)
        "inactive01": PASSWORD,  # 비활성(비밀번호는 맞음)
        "deleted01": PASSWORD,  # 삭제(비밀번호는 맞음)
    }
    bodies = []
    for login_id, password in attempts.items():
        response = login_response(client, login_id, password)
        assert response.status_code == 401
        assert "set-cookie" not in response.headers
        bodies.append(response.json())

    assert bodies == [INVALID_CREDENTIALS] * 5
    assert [_history(db_session, login_id)[-1].result for login_id in attempts] == [
        "UNKNOWN_LOGIN_ID",
        "WRONG_PASSWORD",
        "LOCKED",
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
        assert login_response(client, "alice01", "wrong password!!").json() == INVALID_CREDENTIALS
    member = reload_member(db_session, "alice01")
    assert member.failed_login_count == 5
    assert member.locked_until == locked_at + timedelta(minutes=15)

    # 잠금 중에는 맞는 비밀번호도 같은 401이고 잠금이 늘지 않는다.
    response = login_response(client, "alice01")
    assert response.status_code == 401 and response.json() == INVALID_CREDENTIALS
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
        assert login_response(client, "ghost01").json() == INVALID_CREDENTIALS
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


# ---- AC-7(②)·AC-2(②-보정): 로그인 영역 분리(양방향 차단) ----


@pytest.mark.parametrize("role", ADMIN_ROLES)
def test_admin_roles_log_in_through_admin_login(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock, role: RoleCode
) -> None:
    make_member(db_session, "manager01", role=role)

    response = login_response(client, "manager01", admin=True)

    assert response.status_code == 200
    assert response.json()["user"]["role"] == API_ROLE_VALUES[role]
    assert set(set_cookies(response)) == {"access_token", "refresh_token"}
    assert set_cookies(response)["refresh_token"].attrs["path"] == "/api/v1/auth"
    assert [row.result for row in _history(db_session, "manager01")] == ["SUCCESS"]


@pytest.mark.parametrize(
    ("role", "admin"),
    [
        (RoleCode.USER, True),  # USER의 관리자 로그인
        (RoleCode.SUPER_ADMIN, False),  # 관리자 3역할의 사용자 로그인
        (RoleCode.MIDDLE_ADMIN, False),
        (RoleCode.ADMIN, False),
    ],
)
def test_login_area_mismatch_is_plain_invalid_credentials(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    role: RoleCode,
    admin: bool,
) -> None:
    """맞는 비밀번호여도 틀린 비밀번호와 같은 401이고, 쿠키·묶음이 없고, 실패 수가 늘지 않는다."""
    member = make_member(db_session, "member01", role=role)
    wrong = login_response(client, "member01", "wrong password!!", admin=admin)  # 실패 1회
    assert wrong.status_code == 401

    response = login_response(client, "member01", admin=admin)

    assert response.status_code == 401
    assert response.json() == wrong.json() == INVALID_CREDENTIALS
    assert response.headers.get_list("set-cookie") == []
    assert "access_token" not in response.text and "refresh_token" not in response.text
    assert reload_member(db_session, "member01").failed_login_count == 1
    [*_, last] = _history(db_session, "member01")
    assert (last.result, last.member_id) == ("PORTAL_MISMATCH", member.id)
    assert db_session.scalar(select(RefreshTokenFamily)) is None


def test_repeated_login_area_mismatch_never_locks_account(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "root01", role=RoleCode.SUPER_ADMIN)

    for _ in range(6):
        assert login_response(client, "root01").json() == INVALID_CREDENTIALS

    member = reload_member(db_session, "root01")
    assert member.failed_login_count == 0 and member.locked_until is None
    assert login_response(client, "root01", admin=True).status_code == 200
    results = [row.result for row in _history(db_session, "root01")]
    assert results == ["PORTAL_MISMATCH"] * 6 + ["SUCCESS"]


def test_wrong_password_on_other_portal_is_plain_login_failure(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """비밀번호가 틀리면 영역이 달라도 일반 실패다(실패 수에 넣음)."""
    make_member(db_session, "alice01")

    response = login_response(client, "alice01", "wrong password!!", admin=True)

    assert response.status_code == 401 and response.json() == INVALID_CREDENTIALS
    assert reload_member(db_session, "alice01").failed_login_count == 1


def test_old_admin_login_path_is_gone(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "root01", role=RoleCode.SUPER_ADMIN)

    response = send(
        client,
        "POST",
        "/api/v1/auth/admin-login",
        json={"login_id": "root01", "password": PASSWORD},
    )

    assert response.status_code == 404
    assert "set-cookie" not in response.headers
    assert _history(db_session, "root01") == []


# ---- AC-4(②-보정): 세션 응답(AuthSession) ----


@pytest.mark.parametrize("role", [*ADMIN_ROLES, RoleCode.USER])
def test_login_returns_auth_session_with_lowercase_role_and_access_expiry(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock, role: RoleCode
) -> None:
    member = make_member(db_session, "member01", role=role, must_change_password=True)
    path = USER_LOGIN if role is RoleCode.USER else ADMIN_LOGIN

    response = send(client, "POST", path, json={"login_id": "member01", "password": PASSWORD})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"user", "access_expires_at"}
    assert set(body["user"]) == {"id", "login_id", "display_name", "role", "must_change_password"}
    assert body["user"] == {
        "id": str(member.id),
        "login_id": "member01",
        "display_name": "앨리스",
        "role": API_ROLE_VALUES[role],
        "must_change_password": True,
    }
    assert KST_DATETIME.fullmatch(body["access_expires_at"])
    tokens = tokens_from(response)
    # 발급된 JWT의 exp를 KST로 바꾼 값과 같고, 그 값은 로그인 + 8시간이다.
    assert body["access_expires_at"] == kst_text_of_exp(tokens.access)
    assert access_exp(tokens.access) == kst_epoch(clock.now + timedelta(hours=8))
    for token in (tokens.access, tokens.refresh):
        assert token not in response.text

    # 같은 토큰의 로그인 상태 조회도 같은 형태·값이다(변경 필요 회원도 조회 가능).
    me = send(client, "GET", "/api/v1/auth/me", cookies=tokens.cookies(refresh=False))
    assert me.status_code == 200
    assert me.json() == body
