"""관리 가능 대상과 정보 수정(스토리 ④ AC-5).

대상 회원 역할이 요청자 역할보다 낮아야 바꿀 수 있다. 동급·상위·본인 대상의 정보 수정·상태 변경·
역할 변경·임시 비밀번호 발급은 403이고 DB와 이력이 그대로다.
"""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.security import decrypt_pii
from app.members.constants import MemberAction, RoleCode
from tests.admin_member_support import (
    db_state,
    histories_of,
    issue_temporary_password,
    patch,
    put_role,
    put_status,
    target,
)
from tests.auth_support import Tokens, reload_member
from tests.permission_support import LOGIN_IDS, login_as

SUPER, MID, ADMIN, USER = (
    RoleCode.SUPER_ADMIN,
    RoleCode.MIDDLE_ADMIN,
    RoleCode.ADMIN,
    RoleCode.USER,
)
# 요청자 역할 -> 바꿀 수 있는 대상 역할
MANAGEABLE = {SUPER: {MID, ADMIN, USER}, MID: {ADMIN, USER}, ADMIN: {USER}}


def _setup(client: TestClient, db: Session, actor_role: RoleCode) -> Tokens:
    """요청자로 로그인하고 역할마다 다른 대상 1명씩(`t_<역할>`)을 만든다. 최고관리자 대상은 요청자가
    최고관리자일 때 본인뿐이므로, 다른 역할의 요청자에게는 `root01`을 만든다."""
    tokens = login_as(client, db, actor_role)
    for role in (MID, ADMIN, USER):
        target(db, f"t_{role.value.lower()}", role, email=f"t_{role.value.lower()}@example.com")
    if actor_role is not SUPER:
        target(db, LOGIN_IDS[SUPER], SUPER, email="root@example.com")
    return tokens


def _target_id(db: Session, role: RoleCode, actor_role: RoleCode):
    if role is actor_role:
        return reload_member(db, LOGIN_IDS[actor_role]).id  # 본인
    if role is SUPER:
        return reload_member(db, LOGIN_IDS[SUPER]).id
    return reload_member(db, f"t_{role.value.lower()}").id


# 같은 역할 대상은 본인(요청자)이다. 본인이 아닌 같은 역할 대상은 아래 별도 테스트에서 본다.
CASES = [(actor, role) for actor in (SUPER, MID, ADMIN) for role in (SUPER, MID, ADMIN, USER)]


@pytest.mark.parametrize(("actor_role", "target_role"), CASES)
def test_profile_update_follows_role_hierarchy(
    client: TestClient,
    db_session: Session,
    seeded: None,
    actor_role: RoleCode,
    target_role: RoleCode,
) -> None:
    tokens = _setup(client, db_session, actor_role)
    member_id = _target_id(db_session, target_role, actor_role)
    before = db_state(db_session)

    response = patch(client, tokens, member_id, display_name="바뀐 이름")

    if target_role in MANAGEABLE[actor_role]:
        assert response.status_code == 200, response.text
        assert response.json()["display_name"] == "바뀐 이름"
        assert response.json()["manageable"] is True
    else:
        assert response.status_code == 403, response.text
        assert response.json()["code"] == "FORBIDDEN"
        assert db_state(db_session) == before


DENIED = [
    (actor, role)
    for actor in (SUPER, MID, ADMIN)
    for role in (SUPER, MID, ADMIN)
    if role not in MANAGEABLE[actor]
]


@pytest.mark.parametrize(("actor_role", "target_role"), DENIED)
def test_same_or_higher_or_self_target_is_403_for_every_change(
    client: TestClient,
    db_session: Session,
    seeded: None,
    actor_role: RoleCode,
    target_role: RoleCode,
) -> None:
    tokens = _setup(client, db_session, actor_role)
    if target_role is SUPER:
        # 마지막 최고관리자 규칙(409, 요청자와 무관)이 먼저 적용되지 않도록 활성 최고관리자를
        # 한 명 더 둔다(그 규칙은 test_admin_members_last_super_admin.py에서 본다).
        target(db_session, "root02", SUPER, email="root02@example.com")
    member_id = _target_id(db_session, target_role, actor_role)
    before = db_state(db_session)

    responses = [
        patch(client, tokens, member_id, display_name="x", phone=None),
        put_status(client, tokens, member_id, "inactive"),
        put_role(client, tokens, member_id, "user"),
        issue_temporary_password(client, tokens, member_id),
    ]

    assert [r.status_code for r in responses] == [403] * 4, [r.text for r in responses]
    assert all(r.json()["code"] == "FORBIDDEN" for r in responses)
    assert db_state(db_session) == before


@pytest.mark.parametrize("actor_role", [MID, ADMIN])
def test_other_member_of_same_role_is_also_403(
    client: TestClient, db_session: Session, seeded: None, actor_role: RoleCode
) -> None:
    tokens = _setup(client, db_session, actor_role)
    other = reload_member(db_session, f"t_{actor_role.value.lower()}")  # 본인이 아닌 같은 역할
    before = db_state(db_session)

    assert patch(client, tokens, other.id, display_name="x").status_code == 403
    assert put_status(client, tokens, other.id, "inactive").status_code == 403
    assert put_role(client, tokens, other.id, "user").status_code == 403
    assert issue_temporary_password(client, tokens, other.id).status_code == 403
    assert db_state(db_session) == before


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    return login_as(client, db_session, SUPER)


def test_update_changes_only_sent_fields_and_records_field_names(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(
        db_session, "alice01", display_name="앨리스", email="alice@example.com", phone="01011112222"
    )

    response = patch(
        client, root, member.id, display_name=" 새 이름 ", email=" New@Example.com ", phone=None
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["display_name"], body["email"], body["phone"]) == (
        "새 이름",
        "new@example.com",
        None,
    )
    reloaded = reload_member(db_session, "alice01")
    assert decrypt_pii(reloaded.email_encrypted) == "new@example.com"
    assert reloaded.phone_encrypted is None
    [entry] = [h for h in histories_of(db_session, member.id) if h.action != "SIGNUP"]
    assert entry.action == MemberAction.ADMIN_UPDATE_PROFILE.value
    assert entry.changed_fields == "display_name,email,phone"
    assert entry.actor_member_id == reload_member(db_session, "root01").id
    for value in ("alice@example.com", "new@example.com", "01011112222", "앨리스", "새 이름"):
        assert value not in (entry.changed_fields or "")


def test_update_without_changes_keeps_history(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01", display_name="앨리스", email="alice@example.com")
    before = db_state(db_session)

    response = patch(client, root, member.id, display_name="앨리스", email="ALICE@example.com")

    assert response.status_code == 200
    assert db_state(db_session) == before


def test_update_adds_phone_and_records_only_phone(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    member = target(db_session, "alice01")

    response = patch(client, root, member.id, phone="010-3333-4444")

    assert response.status_code == 200
    assert response.json()["phone"] == "01033334444"
    assert histories_of(db_session, member.id)[-1].changed_fields == "phone"


def test_duplicate_email_is_409_and_nothing_changes(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    target(db_session, "taken01", email="taken@example.com")
    member = target(db_session, "alice01", email="alice@example.com")
    before = db_state(db_session)

    response = patch(client, root, member.id, display_name="새 이름", email="TAKEN@example.com")

    assert response.status_code == 409
    assert response.json() == {
        "code": "DUPLICATE_EMAIL",
        "message": "이미 사용 중인 이메일입니다.",
        "field": "email",
    }
    assert db_state(db_session) == before


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"login_id": "other01"}, "login_id"),
        ({"role": "admin"}, "role"),
        ({"status": "inactive"}, "status"),
        ({"password": "new passphrase!"}, "password"),
        ({"display_name": "   "}, "display_name"),
        ({"display_name": None}, "display_name"),
        ({"email": "bad"}, "email"),
        ({"email": None}, "email"),
        ({"phone": "12345"}, "phone"),
    ],
)
def test_invalid_or_unknown_fields_are_400(
    client: TestClient, db_session: Session, root: Tokens, body: dict, field: str
) -> None:
    member = target(db_session, "alice01")
    before = db_state(db_session)

    response = patch(client, root, member.id, **body)

    assert response.status_code == 400, response.text
    assert response.json()["field"] == field
    assert db_state(db_session) == before
