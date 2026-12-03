"""회원 활성·비활성(스토리 ④ AC-6): 비활성화하면 남은 토큰이 다음 요청부터 401, 로그인 401."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.models import RefreshToken, RefreshTokenFamily
from app.members.constants import MemberAction, RoleCode
from tests.admin_member_support import (
    db_state,
    histories_of,
    history_count,
    put_status,
    target,
)
from tests.auth_support import (
    INVALID_CREDENTIALS,
    Tokens,
    login,
    login_response,
    reload_member,
    send,
)
from tests.permission_support import login_as

UNAUTHORIZED = {"code": "UNAUTHORIZED", "message": "로그인이 필요합니다."}


@pytest.fixture
def mid(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    """기본 시드에서 상태 변경권이 있는 중간관리자."""
    return login_as(client, db_session, RoleCode.MIDDLE_ADMIN)


def _families(db: Session, member_id) -> list[RefreshTokenFamily]:
    query = (
        select(RefreshTokenFamily)
        .where(RefreshTokenFamily.member_id == member_id)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def test_deactivation_ends_existing_sessions_and_blocks_login(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    member = target(db_session, "alice01")
    phone = login(client, "alice01")
    laptop = login(client, "alice01")
    assert send(client, "GET", "/api/v1/me", cookies=phone.cookies()).status_code == 200

    response = put_status(client, mid, member.id, "inactive")

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "inactive"
    for tokens in (phone, laptop):
        me = send(client, "GET", "/api/v1/me", cookies=tokens.cookies(refresh=False))
        assert me.status_code == 401 and me.json() == UNAUTHORIZED
        refreshed = send(
            client, "POST", "/api/v1/auth/refresh", cookies=tokens.cookies(access=False)
        )
        assert refreshed.status_code == 401
    families = _families(db_session, member.id)
    assert len(families) == 2 and all(f.revoked_at is not None for f in families)
    tokens = db_session.scalars(
        select(RefreshToken).where(RefreshToken.family_id.in_([f.id for f in families]))
    ).all()
    assert tokens and all(token.revoked_at is not None for token in tokens)
    denied = login_response(client, "alice01")
    assert denied.status_code == 401
    assert denied.json() == INVALID_CREDENTIALS
    assert reload_member(db_session, "alice01").is_active is False


def test_reactivation_allows_login_again(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    member = target(db_session, "alice01")
    assert put_status(client, mid, member.id, "inactive").status_code == 200
    assert login_response(client, "alice01").status_code == 401

    response = put_status(client, mid, member.id, "active")

    assert response.status_code == 200
    assert response.json()["status"] == "active"
    assert login_response(client, "alice01").status_code == 200
    actions = [h.action for h in histories_of(db_session, member.id)]
    assert actions[-2:] == [MemberAction.DEACTIVATE.value, MemberAction.ACTIVATE.value]
    assert all(h.changed_fields == "status" for h in histories_of(db_session, member.id)[-2:])


@pytest.mark.parametrize("status", ["active", "inactive"])
def test_same_status_is_200_without_history(
    client: TestClient, db_session: Session, mid: Tokens, status: str
) -> None:
    member = target(db_session, "alice01")
    if status == "inactive":
        assert put_status(client, mid, member.id, "inactive").status_code == 200
    session = login(client, "alice01") if status == "active" else None
    before = db_state(db_session)
    histories = history_count(db_session)

    response = put_status(client, mid, member.id, status)

    assert response.status_code == 200
    assert response.json()["status"] == status
    assert history_count(db_session) == histories
    assert db_state(db_session) == before
    if session is not None:  # 활성 회원에게 active를 다시 보내도 로그인은 그대로
        assert send(client, "GET", "/api/v1/me", cookies=session.cookies()).status_code == 200


@pytest.mark.parametrize("value", ["deleted", "ACTIVE", None, ""])
def test_invalid_status_is_400(
    client: TestClient, db_session: Session, mid: Tokens, value: str | None
) -> None:
    member = target(db_session, "alice01")
    before = db_state(db_session)

    response = put_status(client, mid, member.id, value)

    assert response.status_code == 400
    assert response.json()["field"] == "status"
    assert db_state(db_session) == before
