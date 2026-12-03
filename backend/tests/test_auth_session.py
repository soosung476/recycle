"""액세스 토큰 인증(AC-8), 리프레시 회전(AC-9), 로그아웃(AC-10).

②-보정: 로그인 상태 조회의 AuthSession 응답(AC-4), 갱신 200 `{access_expires_at}`와
로그아웃 204(AC-5).
"""

import base64
import json
from datetime import timedelta

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import service as auth_service
from app.auth.models import RefreshToken, RefreshTokenFamily
from app.auth.tokens import create_access_token, hash_refresh_token, kst_epoch
from app.core.config import get_settings
from app.core.kst import now_kst
from tests.auth_support import (
    KST_DATETIME,
    PASSWORD,
    FakeClock,
    Tokens,
    access_exp,
    kst_text_of_exp,
    login,
    make_member,
    reload_member,
    send,
    set_cookies,
    tokens_from,
)

ME = "/api/v1/auth/me"
REFRESH = "/api/v1/auth/refresh"
LOGOUT = "/api/v1/auth/logout"
UNAUTHORIZED = {"code": "UNAUTHORIZED", "message": "로그인이 필요합니다."}


def _me(client: TestClient, tokens: Tokens | None = None, **cookies: str):
    values = tokens.cookies(refresh=False) if tokens else {}
    values.update(cookies)
    return send(client, "GET", ME, cookies=values)


def _refresh(client: TestClient, refresh_token: str | None):
    cookies = {"refresh_token": refresh_token} if refresh_token else None
    return send(client, "POST", REFRESH, cookies=cookies)


def _family(db: Session, tokens: Tokens) -> RefreshTokenFamily:
    token = db.scalar(
        select(RefreshToken)
        .where(RefreshToken.token_hash == hash_refresh_token(tokens.refresh))
        .execution_options(populate_existing=True)
    )
    assert token is not None
    family = db.scalar(
        select(RefreshTokenFamily)
        .where(RefreshTokenFamily.id == token.family_id)
        .execution_options(populate_existing=True)
    )
    assert family is not None
    return family


def _token_row(db: Session, value: str) -> RefreshToken:
    row = db.scalar(
        select(RefreshToken)
        .where(RefreshToken.token_hash == hash_refresh_token(value))
        .execution_options(populate_existing=True)
    )
    assert row is not None
    return row


def _assert_cookies_cleared(response) -> None:
    cookies = set_cookies(response)
    assert cookies["access_token"].value == "" and cookies["refresh_token"].value == ""
    assert cookies["access_token"].attrs["path"] == "/api"
    assert cookies["refresh_token"].attrs["path"] == "/api/v1/auth"
    for cookie in cookies.values():
        assert cookie.attrs["max-age"] == "0"
        assert cookie.attrs["expires"] == "Thu, 01 Jan 1970 00:00:00 GMT"


def _b64(data: dict[str, object]) -> str:
    return base64.urlsafe_b64encode(json.dumps(data).encode()).rstrip(b"=").decode()


def _text(value) -> str:
    return value.strftime("%Y-%m-%d %H:%M:%S")


# ---- AC-8: 로그인 상태 조회와 인증 의존성 ----


def test_me_returns_auth_session_without_secrets(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    member = make_member(db_session, "alice01", phone="01012345678")
    tokens = login(client, "alice01")

    response = _me(client, tokens)

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"user", "access_expires_at"}
    assert body == {
        "user": {
            "id": str(member.id),
            "login_id": "alice01",
            "display_name": "앨리스",
            "role": "user",
            "must_change_password": False,
        },
        "access_expires_at": kst_text_of_exp(tokens.access),
    }
    assert KST_DATETIME.fullmatch(body["access_expires_at"])
    for secret in (
        "alice01@example.com",
        "01012345678",
        PASSWORD,
        "argon2",
        tokens.access,
        tokens.refresh,
    ):
        assert secret not in response.text


def test_me_reports_expiry_of_the_access_token_it_received(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """같은 묶음이라도 요청에 실린 액세스 토큰의 `exp`를 돌려준다(갱신 전·후 토큰이 다름)."""
    make_member(db_session, "alice01")
    login_at = clock.now
    first = login(client, "alice01")
    clock.advance(hours=2)
    second = tokens_from(_refresh(client, first.refresh))
    assert access_exp(second.access) - access_exp(first.access) == 2 * 3600

    old = _me(client, first).json()["access_expires_at"]
    new = _me(client, second).json()["access_expires_at"]

    assert old == kst_text_of_exp(first.access) == _text(login_at + timedelta(hours=8))
    assert new == kst_text_of_exp(second.access) == _text(clock.now + timedelta(hours=8))


def test_me_without_cookie_is_401(client: TestClient, roles: None, clock: FakeClock) -> None:
    response = _me(client)

    assert response.status_code == 401
    assert response.json() == UNAUTHORIZED


def test_tampered_access_token_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    other = make_member(db_session, "bob01")
    tokens = login(client, "alice01")
    header, payload, signature = tokens.access.split(".")
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))

    forged_payload = f"{header}.{_b64({**claims, 'sub': str(other.id)})}.{signature}"
    wrong_key = jwt.encode(claims, "another-secret-key-0123456789-abcdefghij", algorithm="HS256")
    none_alg = f"{_b64({'alg': 'none', 'typ': 'JWT'})}.{payload}."

    for token in (forged_payload, wrong_key, none_alg, "not-a-jwt"):
        response = _me(client, access_token=token)
        assert response.status_code == 401, token
        assert response.json() == UNAUTHORIZED
    assert _me(client, tokens).status_code == 200


def test_expired_access_token_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    member = make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    family = _family(db_session, tokens)

    clock.advance(hours=7, minutes=59, seconds=59)
    assert _me(client, tokens).status_code == 200
    clock.advance(seconds=1)  # 발급 + 8시간
    assert _me(client, tokens).status_code == 401

    # 묶음은 살아 있어도 exp가 지난 토큰은 거부한다(실제 시각 기준으로 만료된 토큰).
    past = now_kst() - timedelta(hours=9)
    expired = create_access_token(
        member.id, family.id, issued_at=past, expires_at=past + timedelta(hours=8)
    )
    clock.now = now_kst()
    assert _me(client, access_token=expired).status_code == 401


def test_member_deactivated_after_login_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    assert _me(client, tokens).status_code == 200

    reload_member(db_session, "alice01").is_active = False
    db_session.commit()

    assert _me(client, tokens).json() == UNAUTHORIZED


def test_member_deleted_after_login_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")

    reload_member(db_session, "alice01").soft_delete()
    db_session.commit()

    assert _me(client, tokens).status_code == 401


def test_access_token_of_revoked_family_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    member = make_member(db_session, "alice01")
    tokens = login(client, "alice01")

    assert auth_service.revoke_all_sessions(db_session, member.id, clock.now) == 1
    db_session.commit()

    assert _me(client, tokens).status_code == 401


def test_access_token_whose_family_expired_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """묶음 만료가 액세스 토큰 exp보다 앞서면(예: 회전 직후 짧은 묶음) 묶음 기준으로 거부한다."""
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    family = _family(db_session, tokens)
    family.expires_at = clock.now + timedelta(hours=1)
    db_session.commit()

    clock.advance(hours=1)

    assert _me(client, tokens).status_code == 401


# ---- AC-9: 갱신 회전 ----


def test_refresh_rotates_tokens_within_same_family(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    login_at = clock.now
    first = login(client, "alice01")
    family = _family(db_session, first)
    clock.advance(hours=2)

    response = _refresh(client, first.refresh)

    assert response.status_code == 200
    second = tokens_from(response)
    assert second.access != first.access and second.refresh != first.refresh
    # 본문은 새 액세스 토큰의 만료 시각 하나뿐이다(토큰 값 없음).
    assert response.json() == {"access_expires_at": kst_text_of_exp(second.access)}
    assert response.json()["access_expires_at"] == _text(clock.now + timedelta(hours=8))
    assert second.access not in response.text and second.refresh not in response.text
    cookies = set_cookies(response)
    assert cookies["access_token"].attrs["path"] == "/api"
    assert cookies["access_token"].attrs["max-age"] == "28800"
    assert cookies["refresh_token"].attrs["path"] == "/api/v1/auth"
    refresh_max_age = int(cookies["refresh_token"].attrs["max-age"])
    assert refresh_max_age == 22 * 3600
    assert clock.now + timedelta(seconds=refresh_max_age) <= login_at + timedelta(hours=24)

    old_row = _token_row(db_session, first.refresh)
    new_row = _token_row(db_session, second.refresh)
    assert old_row.used_at == clock.now
    assert new_row.family_id == family.id and new_row.used_at is None
    assert new_row.expires_at == family.expires_at == login_at + timedelta(hours=24)
    assert _me(client, second).status_code == 200


def test_reused_refresh_token_revokes_whole_family(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    first = login(client, "alice01")
    second = tokens_from(_refresh(client, first.refresh))

    response = _refresh(client, first.refresh)  # 이미 사용한 토큰

    assert response.status_code == 401
    assert response.json() == UNAUTHORIZED
    _assert_cookies_cleared(response)
    family = _family(db_session, first)
    assert family.revoked_at == clock.now
    assert _token_row(db_session, second.refresh).revoked_at == clock.now
    assert _refresh(client, second.refresh).status_code == 401
    assert _me(client, second).status_code == 401
    assert _me(client, first).status_code == 401


def test_refresh_after_family_expiry_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")

    clock.advance(hours=24)
    response = _refresh(client, tokens.refresh)

    assert response.status_code == 401
    _assert_cookies_cleared(response)


def test_refresh_one_hour_before_family_expiry_caps_access_token(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    login_at = clock.now
    tokens = login(client, "alice01")
    family_expires_at = login_at + timedelta(hours=24)

    clock.advance(hours=23)
    response = _refresh(client, tokens.refresh)

    assert response.status_code == 200
    renewed = tokens_from(response)
    # 새 액세스 토큰 만료 = 묶음 만료(로그인 + 24시간)
    assert response.json() == {"access_expires_at": _text(family_expires_at)}
    assert response.json()["access_expires_at"] == kst_text_of_exp(renewed.access)
    claims = jwt.decode(
        renewed.access,
        get_settings().jwt_secret_key.get_secret_value(),
        algorithms=["HS256"],
        options={"verify_exp": False, "verify_iat": False},
    )
    assert claims["exp"] == kst_epoch(family_expires_at)
    cookies = set_cookies(response)
    assert cookies["access_token"].attrs["max-age"] == "3600"
    assert cookies["refresh_token"].attrs["max-age"] == "3600"
    assert _token_row(db_session, renewed.refresh).expires_at == family_expires_at
    assert _me(client, renewed).status_code == 200
    clock.advance(hours=1)
    assert _me(client, renewed).status_code == 401


@pytest.mark.parametrize("refresh_token", [None, "unknown-token-value"])
def test_missing_or_unknown_refresh_token_is_401_and_clears_cookies(
    client: TestClient, roles: None, clock: FakeClock, refresh_token: str | None
) -> None:
    response = _refresh(client, refresh_token)

    assert response.status_code == 401
    _assert_cookies_cleared(response)


def test_refresh_for_deactivated_member_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    reload_member(db_session, "alice01").is_active = False
    db_session.commit()

    assert _refresh(client, tokens.refresh).status_code == 401
    assert _token_row(db_session, tokens.refresh).used_at is None


def test_refresh_for_revoked_family_is_401(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    member = make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    auth_service.revoke_all_sessions(db_session, member.id, clock.now)
    db_session.commit()

    assert _refresh(client, tokens.refresh).status_code == 401


# ---- AC-10: 로그아웃 ----


def test_logout_revokes_current_family_and_clears_cookies(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    device_a = login(client, "alice01")
    device_b = login(client, "alice01")  # 다른 기기(다른 묶음)

    response = send(client, "POST", LOGOUT, cookies=device_a.cookies())

    assert response.status_code == 204
    assert response.content == b""
    _assert_cookies_cleared(response)
    assert _me(client, device_a).status_code == 401
    assert _refresh(client, device_a.refresh).status_code == 401
    assert _family(db_session, device_a).revoked_at == clock.now
    # 다른 기기의 로그인은 유지된다(A11).
    assert _me(client, device_b).status_code == 200
    assert _refresh(client, device_b.refresh).status_code == 200


def test_logout_with_expired_access_token_only(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    clock.advance(hours=9)  # 액세스 토큰 만료
    assert _me(client, tokens).status_code == 401

    response = send(client, "POST", LOGOUT, cookies=tokens.cookies(refresh=False))

    assert response.status_code == 204
    _assert_cookies_cleared(response)
    assert _family(db_session, tokens).revoked_at == clock.now
    assert _refresh(client, tokens.refresh).status_code == 401


def test_logout_with_refresh_cookie_only(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")

    response = send(client, "POST", LOGOUT, cookies=tokens.cookies(access=False))

    assert response.status_code == 204
    assert _me(client, tokens).status_code == 401


def test_logout_without_cookies_and_repeated_logout_succeed(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")

    no_cookie = send(client, "POST", LOGOUT)
    assert no_cookie.status_code == 204
    _assert_cookies_cleared(no_cookie)
    assert _me(client, tokens).status_code == 200  # 쿠키 없는 로그아웃은 아무것도 폐기하지 않음

    for _ in range(2):
        assert send(client, "POST", LOGOUT, cookies=tokens.cookies()).status_code == 204
    # 위조 토큰은 무시하고 성공한다.
    forged = send(client, "POST", LOGOUT, cookies={"access_token": "x.y.z"})
    assert forged.status_code == 204


def test_revoke_all_sessions_revokes_every_family_of_member_only(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    alice = make_member(db_session, "alice01")
    make_member(db_session, "bob01")
    a1, a2 = login(client, "alice01"), login(client, "alice01")
    bob = login(client, "bob01")

    assert auth_service.revoke_all_sessions(db_session, alice.id, clock.now) == 2
    db_session.commit()

    assert _me(client, a1).status_code == 401
    assert _me(client, a2).status_code == 401
    assert _me(client, bob).status_code == 200
    assert auth_service.revoke_all_sessions(db_session, alice.id, clock.now) == 0


def test_browser_like_cookie_jar_flow(
    client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """쿠키 저장소를 그대로 쓰는 브라우저식 흐름: 로그인 -> 조회 -> 갱신 -> 로그아웃."""
    make_member(db_session, "alice01")
    client.cookies.clear()

    login_response = client.post(
        "/api/v1/auth/login", json={"login_id": "alice01", "password": PASSWORD}
    )
    assert login_response.status_code == 200
    assert client.get(ME).status_code == 200
    assert client.post(REFRESH).status_code == 200
    assert client.get(ME).status_code == 200
    assert client.post(LOGOUT).status_code == 204
    assert client.get(ME).status_code == 401
    assert client.post(REFRESH).status_code == 401
