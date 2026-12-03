"""구역 목록과 담당 구역 배정(스토리 ⑤ AC-4, K6)."""

import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.kst import now_kst
from app.members.constants import MemberAction, RoleCode
from app.members.models import MemberHistory
from app.zones import service as zones_service
from app.zones.models import MemberZone
from tests.admin_member_support import (
    db_state,
    histories_of,
    history,
    member_url,
    put_role,
    soft_deleted,
    target,
)
from tests.auth_support import Tokens, reload_member
from tests.permission_support import FORBIDDEN, call, login_as, put_access, put_action
from tests.raw_data_support import load_master

ZONES = "/api/v1/admin/zones"
LOADED_AT = datetime(2026, 12, 3, 9, 0, 0)


def zones_url(member_id: Any) -> str:
    return f"{member_url(member_id)}/zones"


def get_zones(client: TestClient, tokens: Tokens, member_id: Any) -> httpx.Response:
    return call(client, tokens, "GET", zones_url(member_id))


def put_zones(client: TestClient, tokens: Tokens, member_id: Any, zone_ids: Any) -> httpx.Response:
    return call(client, tokens, "PUT", zones_url(member_id), json={"zone_ids": zone_ids})


def zone_ids_of(response: httpx.Response) -> list[str]:
    assert response.status_code == 200, response.text
    return [zone["zone_id"] for zone in response.json()["zones"]]


@pytest.fixture
def master(db_session: Session, tmp_path: Path) -> None:
    load_master(db_session, tmp_path, LOADED_AT)


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None, master: None) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def user_id(db_session: Session, root: Tokens) -> uuid.UUID:
    return target(db_session, "worker01", email="worker01@example.com").id


# ---- 구역 목록 ----


def test_zone_list_is_ordered_by_zone_id_with_bin_counts(client: TestClient, root: Tokens) -> None:
    response = call(client, root, "GET", ZONES)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "zones": [
            {"zone_id": "PZ001", "zone_name": "금촌2동 행정복지센터", "bin_count": 2},
            {"zone_id": "PZ002", "zone_name": "운정1동 행정복지센터", "bin_count": 1},
            {"zone_id": "PZ005", "zone_name": "운정1동 행정복지센터", "bin_count": 1},
        ]
    }


def test_zone_list_is_empty_before_master(
    client: TestClient, db_session: Session, seeded: None
) -> None:
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)

    assert call(client, tokens, "GET", ZONES).json() == {"zones": []}


@pytest.mark.parametrize("role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_every_admin_role_reads_zones_without_menu_permission(
    client: TestClient, db_session: Session, root: Tokens, role: RoleCode
) -> None:
    api_role = {RoleCode.MIDDLE_ADMIN: "mid_admin", RoleCode.ADMIN: "admin"}[role]
    for menu in ("admin_members", "admin_raw_data"):  # 메뉴 접근권을 회수해도
        assert put_access(client, root, api_role, menu, False).status_code == 200
    tokens = login_as(client, db_session, role)

    assert call(client, tokens, "GET", ZONES).status_code == 200


def test_user_cannot_read_zones(client: TestClient, db_session: Session, root: Tokens) -> None:
    tokens = login_as(client, db_session, RoleCode.USER)

    response = call(client, tokens, "GET", ZONES)

    assert response.status_code == 403
    assert response.json() == FORBIDDEN


def test_zone_list_requires_login(client: TestClient, root: Tokens) -> None:
    assert call(client, None, "GET", ZONES).status_code == 401


# ---- 배정 ----


def test_assign_two_zones_then_clear(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    assert zone_ids_of(get_zones(client, root, user_id)) == []

    assigned = put_zones(client, root, user_id, ["PZ005", "PZ001"])

    assert assigned.json() == {
        "zones": [
            {"zone_id": "PZ001", "zone_name": "금촌2동 행정복지센터"},
            {"zone_id": "PZ005", "zone_name": "운정1동 행정복지센터"},
        ]
    }
    assert zone_ids_of(get_zones(client, root, user_id)) == ["PZ001", "PZ005"]

    cleared = put_zones(client, root, user_id, [])

    assert zone_ids_of(cleared) == []
    assert zone_ids_of(get_zones(client, root, user_id)) == []


def test_replace_keeps_one_row_per_zone_and_revives_released_zone(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    for zone_ids in (["PZ001", "PZ002"], ["PZ002", "PZ005"], [], ["PZ001"]):
        assert zone_ids_of(put_zones(client, root, user_id, zone_ids)) == sorted(zone_ids)

    rows = db_session.execute(
        select(MemberZone.zone_id, MemberZone.deleted_at, MemberZone.assigned_by_member_id)
        .where(MemberZone.member_id == user_id)
        .order_by(MemberZone.zone_id)
        .execution_options(populate_existing=True)
    ).all()
    root_id = reload_member(db_session, "root01").id
    assert [(zone, deleted is None, by) for zone, deleted, by in rows] == [
        ("PZ001", True, root_id),
        ("PZ002", False, root_id),
        ("PZ005", False, root_id),
    ]


def test_assignment_history(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    put_zones(client, root, user_id, ["PZ001", "PZ002"])
    put_zones(client, root, user_id, ["PZ002", "PZ001"])  # 같은 구성: 이력 없음
    put_zones(client, root, user_id, ["PZ002", "PZ005"])
    put_zones(client, root, user_id, [])

    stored = [h for h in histories_of(db_session, user_id) if h.action == MemberAction.ASSIGN_ZONES]
    assert [h.changed_fields for h in stored] == [
        "zones:+PZ001|+PZ002",
        "zones:+PZ005|-PZ001",
        "zones:-PZ002|-PZ005",
    ]
    assert {h.actor_member_id for h in stored} == {reload_member(db_session, "root01").id}
    items = history(client, root, user_id).json()["items"]
    zone_items = [i for i in items if i["action"] == "assign_zones"]
    assert [
        (i["changed_fields"], i["added_zone_ids"], i["removed_zone_ids"]) for i in zone_items
    ] == [
        (["zones"], [], ["PZ002", "PZ005"]),
        (["zones"], ["PZ005"], ["PZ001"]),
        (["zones"], ["PZ001", "PZ002"], []),
    ]


def test_zone_ids_with_separators_survive_history(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID, tmp_path: Path
) -> None:
    load_master(db_session, tmp_path, LOADED_AT, 'B900,x,"Z,1|:+",구역,종이팩,80')

    assert zone_ids_of(put_zones(client, root, user_id, ["Z,1|:+"])) == ["Z,1|:+"]

    item = history(client, root, user_id).json()["items"][0]
    assert (item["changed_fields"], item["added_zone_ids"]) == (["zones"], ["Z,1|:+"])


@pytest.mark.parametrize(
    ("zone_ids", "message"),
    [
        (["PZ001", "PZ999"], "구역 목록에 없는 zone_id가 있습니다."),
        (["pz001"], "구역 목록에 없는 zone_id가 있습니다."),  # 대소문자까지 같아야 함
        (["PZ001", "PZ001"], "같은 구역을 두 번 넣을 수 없습니다."),
        (["PZ001", " PZ001 "], "같은 구역을 두 번 넣을 수 없습니다."),
        ([""], "구역 ID는 1~50자여야 합니다."),
    ],
)
def test_unknown_or_duplicate_zone_ids_are_400(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    user_id: uuid.UUID,
    zone_ids: list[str],
    message: str,
) -> None:
    before = db_state(db_session)

    response = put_zones(client, root, user_id, zone_ids)

    assert response.status_code == 400
    assert response.json() == {"code": "VALIDATION_ERROR", "message": message, "field": "zone_ids"}
    assert db_state(db_session) == before
    assert zone_ids_of(get_zones(client, root, user_id)) == []


@pytest.mark.parametrize("body", [{}, {"zone_ids": "PZ001"}, {"zone_ids": [], "x": 1}])
def test_malformed_body_is_400(
    client: TestClient, root: Tokens, user_id: uuid.UUID, body: dict[str, Any]
) -> None:
    response = call(client, root, "PUT", zones_url(user_id), json=body)

    assert response.status_code == 400


@pytest.mark.parametrize("role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_admin_role_target_is_400(
    client: TestClient, db_session: Session, root: Tokens, role: RoleCode
) -> None:
    admin = target(db_session, "staff01", role, email="staff01@example.com")
    before = db_state(db_session)

    response = put_zones(client, root, admin.id, ["PZ001"])

    assert response.status_code == 400
    assert response.json()["code"] == "ZONE_ASSIGNMENT_NOT_ALLOWED"
    assert db_state(db_session) == before


@pytest.mark.parametrize(
    ("actor", "target_role"),
    [
        (RoleCode.ADMIN, RoleCode.ADMIN),  # 같은 역할
        (RoleCode.ADMIN, RoleCode.MIDDLE_ADMIN),  # 높은 역할
        (RoleCode.MIDDLE_ADMIN, RoleCode.SUPER_ADMIN),
    ],
)
def test_same_or_higher_role_target_is_403(
    client: TestClient, db_session: Session, root: Tokens, actor: RoleCode, target_role: RoleCode
) -> None:
    tokens = login_as(client, db_session, actor)
    other = (
        reload_member(db_session, "root01")
        if target_role is RoleCode.SUPER_ADMIN
        else target(db_session, "peer01", target_role, email="peer01@example.com")
    )
    before = db_state(db_session)

    response = put_zones(client, tokens, other.id, ["PZ001"])

    assert response.status_code == 403
    assert db_state(db_session) == before


def test_super_admin_self_is_403(client: TestClient, db_session: Session, root: Tokens) -> None:
    response = put_zones(client, root, reload_member(db_session, "root01").id, ["PZ001"])

    assert response.status_code == 403


@pytest.mark.parametrize("role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_lower_admins_assign_zones_to_users(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID, role: RoleCode
) -> None:
    tokens = login_as(client, db_session, role)

    assert zone_ids_of(put_zones(client, tokens, user_id, ["PZ002"])) == ["PZ002"]


def test_missing_or_deleted_member_is_404(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    soft_deleted(db_session, "worker01", now_kst())

    for member_id in (uuid.uuid4(), user_id):
        assert get_zones(client, root, member_id).status_code == 404
        assert put_zones(client, root, member_id, ["PZ001"]).status_code == 404


def test_put_without_update_permission_is_403_but_get_works(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    assert (
        put_action(client, root, "mid_admin", "admin_members", "update", False).status_code == 200
    )
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)

    denied = put_zones(client, mid, user_id, ["PZ001"])

    assert denied.status_code == 403
    assert denied.json() == FORBIDDEN
    assert get_zones(client, mid, user_id).status_code == 200


def test_get_without_read_permission_is_403(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    assert put_action(client, root, "mid_admin", "admin_members", "read", False).status_code == 200
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)

    assert get_zones(client, mid, user_id).status_code == 403


def test_user_cannot_call_member_zone_api(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    tokens = login_as(client, db_session, RoleCode.USER)

    assert get_zones(client, tokens, user_id).status_code == 403
    assert put_zones(client, tokens, user_id, []).status_code == 403


# ---- 담당 구역 범위(스토리 ⑦이 쓰는 서비스 함수) ----


def test_zone_scope_for_user_is_assigned_zones(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    worker = reload_member(db_session, "worker01")
    empty = zones_service.get_zone_scope(db_session, worker)
    assert (empty.all_zones, empty.zone_ids, empty.is_empty) == (False, frozenset(), True)

    put_zones(client, root, user_id, ["PZ001", "PZ002"])
    put_zones(client, root, user_id, ["PZ002", "PZ005"])  # PZ001 해제

    scope = zones_service.get_zone_scope(db_session, reload_member(db_session, "worker01"))
    assert (scope.all_zones, scope.zone_ids, scope.is_empty) == (
        False,
        frozenset({"PZ002", "PZ005"}),
        False,
    )
    assert scope.allows("PZ002") and not scope.allows("PZ001")


@pytest.mark.parametrize("role", [RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_zone_scope_for_admin_roles_is_all(
    db_session: Session, roles: None, role: RoleCode
) -> None:
    admin = target(db_session, "scope01", role, email="scope01@example.com")

    scope = zones_service.get_zone_scope(db_session, admin)

    assert scope is zones_service.ALL_ZONES
    assert scope.all_zones and not scope.is_empty and scope.allows("ANY")


def test_history_rows_count_only_changes(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    def count() -> int:
        query = (
            select(func.count())
            .select_from(MemberHistory)
            .where(MemberHistory.action == MemberAction.ASSIGN_ZONES.value)
        )
        return int(db_session.scalar(query) or 0)

    put_zones(client, root, user_id, [])  # 처음부터 없음: 변경 없음

    assert count() == 0


# ---- 역할 변경과 담당 구역 ----


@pytest.mark.parametrize(
    ("role", "code"), [("admin", RoleCode.ADMIN), ("mid_admin", RoleCode.MIDDLE_ADMIN)]
)
def test_promoting_user_to_admin_role_releases_zones_with_history(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    user_id: uuid.UUID,
    role: str,
    code: RoleCode,
) -> None:
    # 회귀: 관리자 역할로 바꿔도 배정이 남아 GET에 보이고, 다시 사용자로 바꾸면 되살아났다.
    put_zones(client, root, user_id, ["PZ001", "PZ002"])

    promoted = put_role(client, root, user_id, role)

    assert promoted.status_code == 200, promoted.text
    assert zone_ids_of(get_zones(client, root, user_id)) == []
    active = select(func.count()).where(
        MemberZone.member_id == user_id, MemberZone.deleted_at.is_(None)
    )
    assert db_session.scalar(active) == 0
    stored = [(h.action, h.changed_fields) for h in histories_of(db_session, user_id)]
    assert stored[-2:] == [
        (MemberAction.CHANGE_ROLE, f"role:USER->{code.value}"),
        (MemberAction.ASSIGN_ZONES, "zones:-PZ001|-PZ002"),
    ]
    item = history(client, root, user_id).json()["items"][0]
    assert (item["action"], item["removed_zone_ids"]) == ("assign_zones", ["PZ001", "PZ002"])

    demoted = put_role(client, root, user_id, "user")

    assert demoted.status_code == 200, demoted.text
    assert zone_ids_of(get_zones(client, root, user_id)) == []  # 예전 배정이 되살아나지 않음
    worker = reload_member(db_session, "worker01")
    assert zones_service.get_zone_scope(db_session, worker).is_empty


def test_role_change_without_zones_adds_no_zone_history(
    client: TestClient, db_session: Session, root: Tokens, user_id: uuid.UUID
) -> None:
    assert put_role(client, root, user_id, "admin").status_code == 200
    assert put_role(client, root, user_id, "mid_admin").status_code == 200

    actions = [h.action for h in histories_of(db_session, user_id)]
    assert MemberAction.ASSIGN_ZONES not in actions
    assert actions.count(MemberAction.CHANGE_ROLE) == 2
