"""회원 역할 변경(스토리 ④ AC-8): 로그인 유지·다음 요청부터 새 권한, 부여 불가 역할, 위임 범위."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import MemberAction, RoleCode
from tests.admin_member_support import db_state, histories_of, history, put_role, target
from tests.auth_support import Tokens, login, reload_member
from tests.permission_support import login_as, my_menus, parent_keys


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def test_user_promoted_to_admin_gets_admin_menus_without_relogin(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")
    session = login(client, "alice01")  # 사용자 로그인
    assert parent_keys(my_menus(client, session)) == ["user_analysis", "user_account"]

    response = put_role(client, root, member.id, "admin")

    assert response.status_code == 200, response.text
    assert response.json()["role"] == "admin"
    assert response.json()["manageable"] is True
    assert reload_member(db_session, "alice01").role.role_code is RoleCode.ADMIN
    # 같은 로그인(재로그인 없음)의 다음 요청부터 관리자 메뉴
    assert parent_keys(my_menus(client, session)) == [
        "admin_analysis",
        "admin_operations",
        "admin_system",
        "admin_account",
    ]


def test_role_change_is_recorded_with_previous_and_new_role(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")

    assert put_role(client, root, member.id, "admin").status_code == 200
    assert put_role(client, root, member.id, "mid_admin").status_code == 200

    stored = [
        (h.action, h.changed_fields)
        for h in histories_of(db_session, member.id)
        if h.action == MemberAction.CHANGE_ROLE.value
    ]
    assert stored == [
        ("CHANGE_ROLE", "role:USER->ADMIN"),
        ("CHANGE_ROLE", "role:ADMIN->MIDDLE_ADMIN"),
    ]
    items = history(client, root, member.id).json()["items"]
    assert [
        (i["action"], i["changed_fields"], i["previous_role"], i["new_role"]) for i in items[:2]
    ] == [
        ("change_role", ["role"], "admin", "mid_admin"),
        ("change_role", ["role"], "user", "admin"),
    ]


def test_same_role_is_200_without_history(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")
    before = db_state(db_session)

    response = put_role(client, root, member.id, "user")

    assert response.status_code == 200
    assert response.json()["role"] == "user"
    assert db_state(db_session) == before


def test_super_admin_role_is_not_assignable(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")
    before = db_state(db_session)

    response = put_role(client, root, member.id, "super_admin")

    assert response.status_code == 400
    assert response.json()["code"] == "ROLE_NOT_ASSIGNABLE"
    assert response.json()["field"] == "role"
    assert db_state(db_session) == before


@pytest.mark.parametrize(
    ("actor_role", "target_role", "new_role", "status"),
    [
        # 새 역할이 요청자와 같으면 403
        (RoleCode.MIDDLE_ADMIN, RoleCode.USER, "mid_admin", 403),
        (RoleCode.ADMIN, RoleCode.USER, "admin", 403),
        # 새 역할이 요청자보다 높아도 403
        (RoleCode.ADMIN, RoleCode.USER, "mid_admin", 403),
        # 현재 역할이 요청자와 같으면(낮은 새 역할이어도) 403
        (RoleCode.MIDDLE_ADMIN, RoleCode.MIDDLE_ADMIN, "user", 403),
        # 현재·새 역할이 모두 낮으면 200
        (RoleCode.MIDDLE_ADMIN, RoleCode.USER, "admin", 200),
        (RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN, "user", 200),
        (RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, "admin", 200),
        (RoleCode.ADMIN, RoleCode.USER, "user", 200),  # 같은 역할(변경 없음)
    ],
)
def test_current_and_new_role_must_be_lower_than_requester(
    client: TestClient,
    db_session: Session,
    seeded: None,
    actor_role: RoleCode,
    target_role: RoleCode,
    new_role: str,
    status: int,
) -> None:
    tokens = login_as(client, db_session, actor_role)
    member = target(db_session, "target01", target_role)
    before = db_state(db_session)

    response = put_role(client, tokens, member.id, new_role)

    assert response.status_code == status, response.text
    if status == 403:
        assert response.json()["code"] == "FORBIDDEN"
        assert db_state(db_session) == before
    else:
        assert response.json()["role"] == new_role


@pytest.mark.parametrize("value", ["boss", "USER", None])
def test_invalid_role_is_400(
    client: TestClient, db_session: Session, root: Tokens, value: str | None
) -> None:
    member = target(db_session, "alice01")

    response = put_role(client, root, member.id, value)

    assert response.status_code == 400
    assert response.json()["field"] == "role"
