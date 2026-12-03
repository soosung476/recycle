"""로그 파일에 비밀번호·토큰·이메일·IP 평문이 없다(AC-16)."""

import logging
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.log import setup_logging
from tests.auth_support import CLIENT_IP, PASSWORD, FakeClock, send, set_cookies, signup_body

NEW_PASSWORD = "the second passphrase"
EMAIL = "Logging.Person@Example.com"
PHONE = "010-5555-0199"


@pytest.fixture
def log_file(tmp_path: Path) -> Iterator[Path]:
    path = tmp_path / "auth.log"
    setup_logging(path)
    yield path
    setup_logging(get_settings().log_file)


@pytest.fixture
def ip_client(app: FastAPI, log_file: Path) -> Iterator[TestClient]:
    with TestClient(app, client=(CLIENT_IP, 50000)) as test_client:
        yield test_client


def test_auth_flow_does_not_log_secrets_or_pii(
    ip_client: TestClient, log_file: Path, db_session: Session, roles: None, clock: FakeClock
) -> None:
    secrets: list[str] = [PASSWORD, NEW_PASSWORD, EMAIL, EMAIL.lower(), "01055550199", PHONE]

    signup = send(
        ip_client,
        "POST",
        "/api/v1/auth/signup",
        json=signup_body(login_id="logger01", email=EMAIL, phone=PHONE),
    )
    assert signup.status_code == 201
    bad_signup = send(
        ip_client,
        "POST",
        "/api/v1/auth/signup",
        json=signup_body(
            login_id="logger02", email="x@y.z", password="short", password_confirm="short"
        ),
    )
    assert bad_signup.status_code == 400
    failed = send(
        ip_client,
        "POST",
        "/api/v1/auth/login",
        json={"login_id": "logger01", "password": "wrong " + PASSWORD},
    )
    assert failed.status_code == 401
    secrets.append("wrong " + PASSWORD)

    login = send(
        ip_client, "POST", "/api/v1/auth/login", json={"login_id": "logger01", "password": PASSWORD}
    )
    assert login.status_code == 200
    first = {name: cookie.value for name, cookie in set_cookies(login).items()}
    refreshed = send(ip_client, "POST", "/api/v1/auth/refresh", cookies=first)
    assert refreshed.status_code == 204
    second = {name: cookie.value for name, cookie in set_cookies(refreshed).items()}
    changed = send(
        ip_client,
        "POST",
        "/api/v1/me/password",
        cookies=second,
        json={
            "current_password": PASSWORD,
            "new_password": NEW_PASSWORD,
            "new_password_confirm": NEW_PASSWORD,
        },
    )
    assert changed.status_code == 204
    reused = send(ip_client, "POST", "/api/v1/auth/refresh", cookies=first)  # 재사용 감지 경고
    assert reused.status_code == 401
    secrets += [*first.values(), *second.values()]

    for handler in logging.getLogger().handlers:
        handler.flush()
    content = log_file.read_text(encoding="utf-8")

    # 실제로 이 흐름의 로그가 남았는지(빈 파일 통과 방지)
    for line in (
        "POST /api/v1/auth/signup -> 201",
        "POST /api/v1/auth/login -> 200",
        "POST /api/v1/auth/refresh -> 204",
        "POST /api/v1/me/password -> 204",
        "로그인 실패: result=WRONG_PASSWORD",
        "사용한 리프레시 토큰 재사용",
    ):
        assert line in content
    for secret in secrets:
        assert secret and secret not in content, secret
    assert CLIENT_IP not in content
    assert "argon2" not in content
