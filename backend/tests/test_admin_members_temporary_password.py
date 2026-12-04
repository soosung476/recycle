"""관리자 임시 비밀번호 발급(스토리 ④ AC-10, A15).

응답은 한 번만(`Cache-Control: no-store`), DB에는 해시만, 변경 필요 표시를 켜고 로그인 잠금을 푼다.
그 회원이 임시 비밀번호로 로그인하면 스토리 ②의 강제 변경 흐름을 탄다. 임시 비밀번호는 이력·로그에
남지 않는다.
"""

from collections.abc import Iterator
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.admin_members.service import TEMPORARY_PASSWORD_ALPHABET
from app.core.config import get_settings
from app.core.kst import now_kst
from app.core.log import setup_logging
from app.core.security import verify_password
from app.members.constants import MemberAction, RoleCode
from app.members.models import MemberHistory
from tests.admin_member_support import histories_of, issue_temporary_password, set_member, target
from tests.auth_support import PASSWORD, Tokens, login_response, reload_member, send, tokens_from
from tests.permission_support import login_as

PASSWORD_CHANGE_REQUIRED = {
    "code": "PASSWORD_CHANGE_REQUIRED",
    "message": "임시 비밀번호를 새 비밀번호로 변경한 뒤 이용할 수 있습니다.",
}


@pytest.fixture
def log_file(app: FastAPI, tmp_path: Path) -> Iterator[Path]:
    """앱을 만든 뒤 로그를 임시 파일로 돌린다(앱 생성이 로그 설정을 다시 하므로 그 뒤에)."""
    path = tmp_path / "admin-members.log"
    setup_logging(path)
    yield path
    setup_logging(get_settings().log_file)


@pytest.fixture
def mid(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    """기본 시드에서 수정권(임시 비밀번호 발급)이 있는 중간관리자."""
    return login_as(client, db_session, RoleCode.MIDDLE_ADMIN)


def test_issue_returns_password_once_and_resets_lock(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    member = target(db_session, "alice01")
    set_member(
        db_session,
        "alice01",
        failed_login_count=5,
        locked_until=now_kst() + timedelta(minutes=10),
    )
    old_hash = reload_member(db_session, "alice01").password_hash
    assert login_response(client, "alice01").status_code == 401  # 잠겨 있다

    response = issue_temporary_password(client, mid, member.id)

    assert response.status_code == 200, response.text
    assert set(response.json()) == {"temporary_password"}
    temporary = response.json()["temporary_password"]
    assert len(temporary) >= 12
    assert set(temporary) <= set(TEMPORARY_PASSWORD_ALPHABET)
    assert "no-store" in response.headers["cache-control"]
    reloaded = reload_member(db_session, "alice01")
    assert reloaded.password_hash != old_hash
    assert reloaded.password_hash.startswith("$argon2id$")
    assert temporary not in reloaded.password_hash
    assert verify_password(temporary, reloaded.password_hash)[0] is True
    assert reloaded.must_change_password is True
    assert (reloaded.failed_login_count, reloaded.locked_until) == (0, None)
    [entry] = [
        h
        for h in histories_of(db_session, member.id)
        if h.action == MemberAction.ISSUE_TEMPORARY_PASSWORD.value
    ]
    assert entry.changed_fields == "password"
    assert entry.actor_member_id == reload_member(db_session, "mid01").id


def test_each_issue_gives_a_new_password(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    member = target(db_session, "alice01")

    first = issue_temporary_password(client, mid, member.id).json()["temporary_password"]
    second = issue_temporary_password(client, mid, member.id).json()["temporary_password"]

    assert first != second
    stored = reload_member(db_session, "alice01").password_hash
    assert verify_password(second, stored)[0] is True
    assert verify_password(first, stored)[0] is False


def test_login_with_temporary_password_requires_change(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    member = target(db_session, "alice01")
    temporary = issue_temporary_password(client, mid, member.id).json()["temporary_password"]
    assert login_response(client, "alice01", PASSWORD).status_code == 401  # 이전 비밀번호는 끝

    logged_in = login_response(client, "alice01", temporary)

    assert logged_in.status_code == 200, logged_in.text
    assert logged_in.json()["user"]["must_change_password"] is True
    tokens = tokens_from(logged_in)
    me = send(client, "GET", "/api/v1/me", cookies=tokens.cookies(refresh=False))
    assert me.status_code == 403
    assert me.json() == PASSWORD_CHANGE_REQUIRED
    changed = send(
        client,
        "PUT",
        "/api/v1/me/password/temporary",
        cookies=tokens.cookies(refresh=False),
        json={
            "new_password": "my own new passphrase",
            "new_password_confirm": "my own new passphrase",
        },
    )
    assert changed.status_code == 204
    again = login_response(client, "alice01", "my own new passphrase")
    assert again.status_code == 200 and again.json()["user"]["must_change_password"] is False


def test_existing_session_is_limited_to_password_change_after_issue(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    member = target(db_session, "alice01")
    session = login_response(client, "alice01")
    tokens = tokens_from(session)
    assert send(client, "GET", "/api/v1/me", cookies=tokens.cookies()).status_code == 200

    assert issue_temporary_password(client, mid, member.id).status_code == 200

    me = send(client, "GET", "/api/v1/me", cookies=tokens.cookies(refresh=False))
    assert me.status_code == 403 and me.json() == PASSWORD_CHANGE_REQUIRED


def test_temporary_password_is_not_in_history_or_logs(
    client: TestClient, db_session: Session, mid: Tokens, log_file: Path
) -> None:
    member = target(db_session, "alice01")

    temporary = issue_temporary_password(client, mid, member.id).json()["temporary_password"]
    login_response(client, "alice01", temporary)

    rows = db_session.execute(select(MemberHistory)).scalars().all()
    for row in rows:
        for column in MemberHistory.__table__.columns:
            assert temporary not in str(getattr(row, column.key)), column.key
    logged = log_file.read_text(encoding="utf-8")
    assert "임시 비밀번호 발급" in logged  # 발급 자체는 기록된다(값 없이)
    assert temporary not in logged
