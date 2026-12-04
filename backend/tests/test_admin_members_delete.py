"""회원 삭제(스토리 ④ AC-9): 소프트 삭제, 상세·변경 404, 검색 제외, 토큰 401, 로그인 401."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.models import RefreshTokenFamily
from app.members.constants import MemberAction, RoleCode
from app.members.models import Member
from tests.admin_member_support import (
    db_state,
    delete,
    detail,
    histories_of,
    patch,
    put_role,
    put_status,
    search,
    target,
)
from tests.auth_support import INVALID_CREDENTIALS, Tokens, login, login_response, send
from tests.permission_support import login_as

NOT_FOUND = {"code": "NOT_FOUND", "message": "회원을 찾을 수 없습니다."}


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    """기본 시드에서 삭제권은 최고관리자만 가진다."""
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def test_delete_soft_deletes_and_ends_sessions(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01", email="alice@example.com")
    session = login(client, "alice01")

    response = delete(client, root, member.id)

    assert response.status_code == 204
    assert response.content == b""
    row = db_session.scalar(
        select(Member).where(Member.id == member.id).execution_options(populate_existing=True)
    )
    assert row is not None  # 행은 남는다
    assert row.deleted_at is not None
    assert row.is_active is True  # deleted_at만 표시
    assert row.login_id == "alice01"
    families = db_session.scalars(
        select(RefreshTokenFamily)
        .where(RefreshTokenFamily.member_id == member.id)
        .execution_options(populate_existing=True)
    ).all()
    assert families and all(f.revoked_at is not None for f in families)

    assert detail(client, root, member.id).json() == NOT_FOUND
    assert "alice01" not in [i["login_id"] for i in search(client, root).json()["items"]]
    me = send(client, "GET", "/api/v1/me", cookies=session.cookies(refresh=False))
    assert me.status_code == 401
    refreshed = send(client, "POST", "/api/v1/auth/refresh", cookies=session.cookies(access=False))
    assert refreshed.status_code == 401
    denied = login_response(client, "alice01")
    assert denied.status_code == 401 and denied.json() == INVALID_CREDENTIALS
    assert histories_of(db_session, member.id)[-1].action == MemberAction.DELETE.value


def test_deleted_member_cannot_be_deleted_or_changed_again(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")
    assert delete(client, root, member.id).status_code == 204
    before = db_state(db_session)

    responses = [
        delete(client, root, member.id),
        patch(client, root, member.id, display_name="x"),
        put_status(client, root, member.id, "active"),
        put_role(client, root, member.id, "admin"),
    ]

    assert [r.status_code for r in responses] == [404] * 4
    assert all(r.json() == NOT_FOUND for r in responses)
    assert db_state(db_session) == before


def test_deleted_login_id_and_email_are_not_reusable(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01", email="alice@example.com")
    assert delete(client, root, member.id).status_code == 204

    signup = send(
        client,
        "POST",
        "/api/v1/auth/signup",
        json={
            "login_id": "alice01",
            "display_name": "새 앨리스",
            "email": "other@example.com",
            "password": "brand new passphrase",
            "password_confirm": "brand new passphrase",
        },
    )

    assert signup.status_code == 409
    assert signup.json()["code"] == "DUPLICATE_LOGIN_ID"
