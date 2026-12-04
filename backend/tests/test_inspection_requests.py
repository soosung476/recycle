"""사용자 점검 요청 등록(스토리 ⑦-2 AC-7 앞부분, 명세 4절 '점검 요청' R6·R7, 8절).

PZ001을 배정받은 사용자 둘(user01·user02)과 관리자가 11/28 결과로 확인한다. 동시 요청은
`test_inspection_requests_concurrency.py`다.
"""

import uuid
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.ids import uuid7
from app.inspections import repository as inspections_repository
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import FakeClock, Tokens, reload_member
from tests.bin_support import (
    ADMIN_BASE,
    USER_BASE,
    assign_zones,
    post_detail,
    post_list,
    post_request,
)
from tests.dashboard_support import DAY28_TEXT, START, apply_folder, bad_request, ok
from tests.permission_support import FORBIDDEN, LOGIN_IDS, login_as, put_action
from tests.result_support import DAY28, load_real_master

OTHER = "user02"
REASON = "수거함이 가득 차 넘칠 것 같습니다."
OPEN = {
    "code": "INSPECTION_REQUEST_OPEN",
    "message": "이 수거함에는 처리 중인 점검 요청이 있습니다.",
}


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None, clock: FakeClock) -> Tokens:
    clock.now = START
    load_real_master(db_session)
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    apply_folder(client, tokens, DAY28)
    return tokens


@pytest.fixture
def user(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    tokens = login_as(client, db_session, RoleCode.USER)
    assign_zones(client, db_session, root, ["PZ001"])
    return tokens


@pytest.fixture
def other(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    tokens = login_as(client, db_session, RoleCode.USER, login_id=OTHER)
    assign_zones(client, db_session, root, ["PZ001"], login_id=OTHER)
    return tokens


def _created(response: Any) -> dict[str, Any]:
    assert response.status_code == 201, response.text
    return response.json()


def _detail(client: TestClient, tokens: Tokens, base: str, bin_id: str = "B001") -> dict[str, Any]:
    return ok(post_detail(client, tokens, base, period_start=DAY28_TEXT, bin_id=bin_id))


def _list_row(client: TestClient, tokens: Tokens, bin_id: str) -> dict[str, Any]:
    result = ok(
        post_list(client, tokens, USER_BASE, period_start=DAY28_TEXT, tab="all", keyword=bin_id)
    )["result"]
    [row] = [item for item in result["items"] if item["bin_id"] == bin_id]
    return row


def _open_count(db: Session, bin_id: str) -> int:
    query = select(func.count()).where(
        InspectionRequest.bin_id == bin_id,
        InspectionRequest.status.in_(["received", "reviewing"]),
    )
    return int(db.scalar(query) or 0)


def _set_status(db: Session, status: str) -> None:
    db.execute(update(InspectionRequest).values(status=status))
    db.commit()


def test_user_creates_request(
    client: TestClient, db_session: Session, user: Tokens, clock: FakeClock
) -> None:
    created = _created(post_request(client, user, bin_id=" B001 ", reason=f"  {REASON}  "))

    assert set(created) == {
        "request_id",
        "bin_id",
        "reason",
        "status",
        "result",
        "result_reason",
        "created_at",
        "processed_at",
    }
    assert uuid.UUID(created["request_id"]).version == 7
    assert created["bin_id"] == "B001"
    assert created["reason"] == REASON
    assert created["status"] == "received"
    assert created["result"] is None
    assert created["result_reason"] is None
    assert created["processed_at"] is None
    assert created["created_at"] == clock.now.strftime("%Y-%m-%d %H:%M:%S")

    row = db_session.get(InspectionRequest, uuid.UUID(created["request_id"]))
    assert row is not None
    assert (row.zone_id, row.version, row.open_bin_id) == ("PZ001", 1, "B001")
    assert row.requester_member_id == reload_member(db_session, LOGIN_IDS[RoleCode.USER]).id

    detail = _detail(client, user, USER_BASE)
    assert detail["inspection"]["has_open_request"] is True
    assert detail["inspection"]["my_requests"] == [created]
    assert _list_row(client, user, "B001")["has_open_request"] is True
    assert _list_row(client, user, "B002")["has_open_request"] is False


def test_request_is_recorded_in_history(
    client: TestClient, db_session: Session, user: Tokens
) -> None:
    created = _created(post_request(client, user, bin_id="B001", reason=REASON))

    histories = list(
        db_session.scalars(
            select(InspectionRequestHistory).where(
                InspectionRequestHistory.request_id == uuid.UUID(created["request_id"])
            )
        )
    )
    assert len(histories) == 1
    history = histories[0]
    assert history.action == "CREATE"
    assert (history.from_status, history.to_status) == (None, "received")
    assert (history.result, history.reason, history.version) == (None, REASON, 1)
    assert history.actor_member_id == reload_member(db_session, LOGIN_IDS[RoleCode.USER]).id


def test_second_request_on_open_bin_is_409(
    client: TestClient, db_session: Session, root: Tokens, user: Tokens, other: Tokens
) -> None:
    created = _created(post_request(client, user, bin_id="B001", reason=REASON))

    again = post_request(client, user, bin_id="B001", reason="다시 요청")
    by_other = post_request(client, other, bin_id="B001", reason="다른 사용자")

    assert (again.status_code, again.json()) == (409, OPEN)
    assert (by_other.status_code, by_other.json()) == (409, OPEN)
    assert _open_count(db_session, "B001") == 1
    other_detail = _detail(client, other, USER_BASE)
    assert other_detail["inspection"] == {"has_open_request": True, "my_requests": []}
    assert _detail(client, user, USER_BASE)["inspection"]["my_requests"] == [created]
    admin_detail = _detail(client, root, ADMIN_BASE)
    assert admin_detail["inspection"] == {"has_open_request": True, "my_requests": []}
    # 다른 수거함은 따로 센다
    _created(post_request(client, other, bin_id="B002", reason=REASON))


@pytest.mark.parametrize("status", ["done", "on_hold"])
def test_closed_request_allows_new_request(
    client: TestClient, db_session: Session, user: Tokens, clock: FakeClock, status: str
) -> None:
    first = _created(post_request(client, user, bin_id="B001", reason=REASON))
    _set_status(db_session, status)
    assert _detail(client, user, USER_BASE)["inspection"]["has_open_request"] is False

    clock.advance(minutes=1)
    second = _created(post_request(client, user, bin_id="B001", reason="두 번째"))

    my_requests = _detail(client, user, USER_BASE)["inspection"]["my_requests"]
    assert [item["request_id"] for item in my_requests] == [
        second["request_id"],
        first["request_id"],
    ]
    assert [item["status"] for item in my_requests] == ["received", status]


def test_reviewing_request_is_still_open(
    client: TestClient, db_session: Session, user: Tokens
) -> None:
    _created(post_request(client, user, bin_id="B001", reason=REASON))
    _set_status(db_session, "reviewing")

    response = post_request(client, user, bin_id="B001", reason=REASON)

    assert (response.status_code, response.json()) == (409, OPEN)


@pytest.mark.parametrize("reason", ["", "   ", "가" * 501, None, 1])
def test_bad_reason_is_400(
    client: TestClient, db_session: Session, user: Tokens, reason: Any
) -> None:
    response = post_request(client, user, bin_id="B001", reason=reason)

    assert bad_request(response) == ("VALIDATION_ERROR", "reason")
    assert _open_count(db_session, "B001") == 0


def test_reason_of_500_chars_is_201(client: TestClient, user: Tokens) -> None:
    created = _created(post_request(client, user, bin_id="B001", reason="가" * 500))

    assert created["reason"] == "가" * 500


@pytest.mark.parametrize("bin_id", ["B018", "B999", "b001", "", None])
def test_bin_outside_assignment_or_missing_is_400(
    client: TestClient, db_session: Session, user: Tokens, bin_id: Any
) -> None:
    response = post_request(client, user, bin_id=bin_id, reason=REASON)

    assert bad_request(response) == ("VALIDATION_ERROR", "bin_id")
    assert db_session.scalar(select(func.count()).select_from(InspectionRequest)) == 0


def test_unknown_field_is_400(client: TestClient, user: Tokens) -> None:
    response = post_request(client, user, bin_id="B001", reason=REASON, status="done")

    assert bad_request(response) == ("VALIDATION_ERROR", "status")


@pytest.mark.parametrize("role", [RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_admin_roles_cannot_create(
    client: TestClient, db_session: Session, root: Tokens, role: RoleCode
) -> None:
    tokens = root if role is RoleCode.SUPER_ADMIN else login_as(client, db_session, role)

    response = post_request(client, tokens, bin_id="B001", reason=REASON)

    assert (response.status_code, response.json()) == (403, FORBIDDEN)


def test_revoking_bins_create_is_403(client: TestClient, root: Tokens, user: Tokens) -> None:
    assert put_action(client, root, "user", "bins", "create", False).status_code == 200

    response = post_request(client, user, bin_id="B001", reason=REASON)

    assert (response.status_code, response.json()) == (403, FORBIDDEN)
    # 조회 권한은 그대로
    assert _detail(client, user, USER_BASE)["inspection"]["has_open_request"] is False


def test_anonymous_is_401(client: TestClient, root: Tokens) -> None:
    assert post_request(client, None, bin_id="B001", reason=REASON).status_code == 401


def test_unique_open_bin_constraint_turns_into_409(
    client: TestClient,
    db_session: Session,
    user: Tokens,
    other: Tokens,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """앱 검사를 지나쳐도(동시 요청) DB의 생성 열 고유 제약이 막고 409로 답한다."""
    _created(post_request(client, user, bin_id="B001", reason=REASON))
    monkeypatch.setattr(inspections_repository, "has_open_request", lambda db, bin_id: False)

    response = post_request(client, other, bin_id="B001", reason=REASON)

    assert (response.status_code, response.json()) == (409, OPEN)
    assert _open_count(db_session, "B001") == 1


def test_db_rejects_second_open_request_but_allows_closed_ones(
    db_session: Session, user: Tokens
) -> None:
    member_id = reload_member(db_session, LOGIN_IDS[RoleCode.USER]).id

    def request(status: str) -> InspectionRequest:
        now = START
        return InspectionRequest(
            id=uuid7(),
            bin_id="B003",
            zone_id="PZ001",
            requester_member_id=member_id,
            reason=REASON,
            status=status,
            version=1,
            created_at=now,
            updated_at=now,
        )

    db_session.add_all([request("done"), request("done"), request("on_hold"), request("received")])
    db_session.commit()

    with db_session.begin_nested():
        db_session.add(request("reviewing"))
        with pytest.raises(IntegrityError):
            db_session.flush()
    assert _open_count(db_session, "B003") == 1
