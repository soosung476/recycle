"""마지막 활성 최고관리자 보호(스토리 ④ AC-7 앞부분, 명세 7.1 '최초 최고관리자', K7).

대상이 마지막 활성 최고관리자이면 비활성화·삭제·역할 변경은 요청자와 무관하게 409
`LAST_SUPER_ADMIN`이고 아무것도 바뀌지 않는다. 동시 요청은 `test_admin_members_concurrency.py`.
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.kst import now_kst
from app.members.constants import RoleCode
from tests.admin_member_support import (
    db_state,
    delete,
    put_role,
    put_status,
    set_member,
    soft_deleted,
    target,
)
from tests.auth_support import Tokens, reload_member
from tests.permission_support import login_as

LAST_SUPER_ADMIN = {
    "code": "LAST_SUPER_ADMIN",
    "message": "마지막 활성 최고관리자는 비활성화·삭제하거나 역할을 바꿀 수 없습니다.",
}


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    """유일한 최고관리자 `root01`."""
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _changes(client: TestClient, tokens: Tokens, member_id) -> list:
    return [
        put_status(client, tokens, member_id, "inactive"),
        delete(client, tokens, member_id),
        put_role(client, tokens, member_id, "mid_admin"),
        put_role(client, tokens, member_id, "user"),
    ]


def test_only_super_admin_cannot_deactivate_delete_or_demote_self(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    root_id = reload_member(db_session, "root01").id
    before = db_state(db_session)

    responses = _changes(client, root, root_id)

    assert [r.status_code for r in responses] == [409] * 4
    assert all(r.json() == LAST_SUPER_ADMIN for r in responses)
    assert db_state(db_session) == before
    member = reload_member(db_session, "root01")
    assert (member.is_active, member.deleted_at, member.role.role_code) == (
        True,
        None,
        RoleCode.SUPER_ADMIN,
    )


@pytest.mark.parametrize("actor_role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_last_super_admin_rule_applies_whoever_asks(
    client: TestClient, db_session: Session, seeded: None, actor_role: RoleCode
) -> None:
    root = target(db_session, "root01", RoleCode.SUPER_ADMIN)
    tokens = login_as(client, db_session, actor_role)
    before = db_state(db_session)

    # 동급·상위 대상이라 403일 요청도 마지막 최고관리자 규칙이 먼저다(삭제권은 기본 시드에 없음).
    responses = [
        put_status(client, tokens, root.id, "inactive"),
        put_role(client, tokens, root.id, "user"),
    ]

    assert [r.status_code for r in responses] == [409, 409]
    assert all(r.json() == LAST_SUPER_ADMIN for r in responses)
    assert db_state(db_session) == before


def test_inactive_or_deleted_super_admins_do_not_count(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    target(db_session, "root02", RoleCode.SUPER_ADMIN, email="root02@example.com")
    target(db_session, "root03", RoleCode.SUPER_ADMIN, email="root03@example.com")
    set_member(db_session, "root02", is_active=False)
    soft_deleted(db_session, "root03", now_kst())
    root_id = reload_member(db_session, "root01").id
    before = db_state(db_session)

    responses = _changes(client, root, root_id)

    assert [r.status_code for r in responses] == [409] * 4
    assert db_state(db_session) == before


def test_with_another_active_super_admin_the_same_role_rule_gives_403(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    other = target(db_session, "root02", RoleCode.SUPER_ADMIN, email="root02@example.com")
    root_id = reload_member(db_session, "root01").id
    before = db_state(db_session)

    for member_id in (root_id, other.id):  # 본인, 다른 최고관리자(동급)
        responses = _changes(client, root, member_id)
        assert [r.status_code for r in responses] == [403] * 4, [r.text for r in responses]
    assert db_state(db_session) == before


def test_super_admin_role_cannot_be_granted(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")
    mid = target(db_session, "mid002", RoleCode.MIDDLE_ADMIN)
    before = db_state(db_session)

    for member_id in (member.id, mid.id, reload_member(db_session, "root01").id):
        response = put_role(client, root, member_id, "super_admin")
        assert response.status_code == 400
        assert response.json() == {
            "code": "ROLE_NOT_ASSIGNABLE",
            "message": "최고관리자 역할은 부여할 수 없습니다.",
            "field": "role",
        }
    assert db_state(db_session) == before
