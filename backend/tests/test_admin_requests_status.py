"""관리자 조치 요청 상태 변경(스토리 ⑧-2 AC-1~AC-5·AC-7, 명세 '관리자 요청 처리와 권한 이력', B6).

요청은 사용자 API로 등록하고 상태는 관리자 API로 바꾼다. master는 샘플 120개 수거함이고 11/28 결과를
반영해 두어 사용자 수거함 목록·상세에서 바뀐 상태를 확인한다.
"""

import uuid
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.inspections import admin_service
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.admin_request_support import get_detail, post_list, put_status, text
from tests.auth_support import FakeClock, Tokens, reload_member
from tests.bin_support import (
    USER_BASE,
    assign_zones,
    post_detail,
    post_request,
)
from tests.bin_support import (
    post_list as post_bin_list,
)
from tests.dashboard_support import DAY28_TEXT, START, apply_folder, bad_request, ok
from tests.permission_support import FORBIDDEN, call, login_as, put_action
from tests.result_support import DAY28, load_real_master

BIN = "B001"
REASON_TEXT = "수거함이 가득 찼습니다."
NOT_FOUND = {"code": "INSPECTION_REQUEST_NOT_FOUND", "message": "점검 요청을 찾을 수 없습니다."}
VERSION_CONFLICT = "INSPECTION_VERSION_CONFLICT"
INVALID_TRANSITION = "INSPECTION_INVALID_TRANSITION"
RESULTS = ["collection_needed", "site_check_needed", "on_hold"]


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
def request_id(client: TestClient, user: Tokens, clock: FakeClock) -> str:
    """사용자가 B001에 등록한 received 요청(version 1)."""
    response = post_request(client, user, bin_id=BIN, reason=REASON_TEXT)
    assert response.status_code == 201, response.text
    clock.advance(minutes=10)
    return response.json()["request_id"]


def _ref(db: Session, login_id: str) -> dict[str, Any]:
    member = reload_member(db, login_id)
    return {
        "member_id": str(member.id),
        "login_id": member.login_id,
        "display_name": member.display_name,
    }


def _row(db: Session, request_id: str) -> InspectionRequest:
    db.expire_all()
    row = db.get(InspectionRequest, uuid.UUID(request_id))
    assert row is not None
    return row


def _history_count(db: Session, request_id: str) -> int:
    query = select(func.count()).where(InspectionRequestHistory.request_id == uuid.UUID(request_id))
    return int(db.scalar(query) or 0)


def _snapshot(db: Session, request_id: str) -> tuple[Any, ...]:
    row = _row(db, request_id)
    return (
        row.status,
        row.result,
        row.result_reason,
        row.version,
        row.updated_at,
        row.processed_at,
        row.processed_by_member_id,
        _history_count(db, request_id),
    )


def _review(client: TestClient, tokens: Tokens, request_id: str, version: int = 1) -> dict:
    return ok(put_status(client, tokens, request_id, status="reviewing", version=version))


def _close(
    client: TestClient,
    tokens: Tokens,
    request_id: str,
    status: str = "done",
    result: str = "collection_needed",
    version: int = 2,
) -> dict[str, Any]:
    body = {"status": status, "result": result, "result_reason": "처리함", "version": version}
    return ok(put_status(client, tokens, request_id, **body))


def _list_item(client: TestClient, tokens: Tokens, request_id: str) -> dict[str, Any]:
    page = ok(post_list(client, tokens, size=100))
    [item] = [item for item in page["items"] if item["request_id"] == request_id]
    return item


def _conflict(response: httpx.Response, code: str) -> dict[str, Any]:
    assert response.status_code == 409, response.text
    body = response.json()
    assert set(body) == {"code", "message", "current"}
    assert body["code"] == code
    assert body["message"]
    return body["current"]


# ---- AC-1: 접수 -> 검토 중 -> 완료, 처리자·시각·이력 ----


def test_received_to_reviewing_to_done(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    user: Tokens,
    request_id: str,
    clock: FakeClock,
) -> None:
    created_at = START
    reviewed_at = clock.now
    root_ref = _ref(db_session, "root01")
    user_ref = _ref(db_session, "user01")

    reviewing = _review(client, root, request_id)

    assert reviewing["request_id"] == request_id
    assert reviewing["status"] == "reviewing"
    assert (reviewing["result"], reviewing["result_reason"]) == (None, None)
    assert reviewing["version"] == 2
    assert reviewing["processed_by"] == root_ref
    assert reviewing["processed_at"] == text(reviewed_at)
    assert reviewing["updated_at"] == text(reviewed_at)
    assert reviewing["created_at"] == text(created_at)
    assert {"bin", "latest", "history"} <= set(reviewing)
    row = _row(db_session, request_id)
    assert (row.status, row.result, row.result_reason, row.version) == (
        "reviewing",
        None,
        None,
        2,
    )
    assert row.processed_at == reviewed_at
    assert str(row.processed_by_member_id) == root_ref["member_id"]

    clock.advance(minutes=5)
    done_at = clock.now
    done = ok(
        put_status(
            client,
            root,
            request_id,
            status="done",
            result="collection_needed",
            result_reason="  현장 수거 완료  ",
            version=2,
        )
    )

    assert done["status"] == "done"
    assert done["result"] == "collection_needed"
    assert done["result_reason"] == "현장 수거 완료"
    assert done["version"] == 3
    assert done["processed_by"] == root_ref
    assert (done["processed_at"], done["updated_at"]) == (text(done_at), text(done_at))
    row = _row(db_session, request_id)
    assert (row.status, row.result, row.result_reason, row.version) == (
        "done",
        "collection_needed",
        "현장 수거 완료",
        3,
    )
    assert row.processed_at == done_at
    assert row.updated_at == done_at
    assert row.open_bin_id is None  # 처리 중이 아님

    assert done["history"] == [
        {
            "action": "CREATE",
            "from_status": None,
            "to_status": "received",
            "result": None,
            "reason": REASON_TEXT,
            "version": 1,
            "actor": user_ref,
            "created_at": text(created_at),
        },
        {
            "action": "STATUS_CHANGE",
            "from_status": "received",
            "to_status": "reviewing",
            "result": None,
            "reason": None,
            "version": 2,
            "actor": root_ref,
            "created_at": text(reviewed_at),
        },
        {
            "action": "STATUS_CHANGE",
            "from_status": "reviewing",
            "to_status": "done",
            "result": "collection_needed",
            "reason": "현장 수거 완료",
            "version": 3,
            "actor": root_ref,
            "created_at": text(done_at),
        },
    ]
    rows = db_session.scalars(
        select(InspectionRequestHistory)
        .where(InspectionRequestHistory.request_id == uuid.UUID(request_id))
        .order_by(InspectionRequestHistory.created_at, InspectionRequestHistory.id)
    ).all()
    assert [
        (h.action, h.from_status, h.to_status, h.result, h.reason, h.version, h.created_at)
        for h in rows
    ] == [
        ("CREATE", None, "received", None, REASON_TEXT, 1, created_at),
        ("STATUS_CHANGE", "received", "reviewing", None, None, 2, reviewed_at),
        (
            "STATUS_CHANGE",
            "reviewing",
            "done",
            "collection_needed",
            "현장 수거 완료",
            3,
            done_at,
        ),
    ]
    assert [str(h.actor_member_id) for h in rows[1:]] == [root_ref["member_id"]] * 2
    # 응답은 상세 조회와 같은 형태·값이다
    assert ok(get_detail(client, root, request_id)) == done


def test_processor_is_updated_on_every_change(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    request_id: str,
    clock: FakeClock,
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)
    _review(client, root, request_id)
    clock.advance(minutes=1)

    closed = _close(client, admin, request_id, status="on_hold", result="on_hold")

    assert closed["processed_by"] == _ref(db_session, "admin01")
    assert closed["processed_at"] == text(clock.now)
    assert [entry["actor"]["login_id"] for entry in closed["history"]] == [
        "user01",
        "root01",
        "admin01",
    ]


def test_response_is_state_right_after_this_change(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    request_id: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """응답 상세는 커밋 전 같은 트랜잭션에서 읽는다: 커밋 직후 다른 관리자가 또 바꿔도 응답은 이
    변경 직후 상태다(검수 권고 ⑧-2 R1-3 회귀)."""
    original = admin_service.retry_on_conflict

    def then_another_admin_changes(db: Session, operation: Any, **kwargs: Any) -> Any:
        outcome = original(db, operation, **kwargs)
        db.execute(
            update(InspectionRequest)
            .where(InspectionRequest.id == uuid.UUID(request_id))
            .values(version=InspectionRequest.version + 1, result_reason="다른 관리자")
        )
        db.commit()
        return outcome

    monkeypatch.setattr(admin_service, "retry_on_conflict", then_another_admin_changes)

    body = ok(put_status(client, root, request_id, status="reviewing", version=1))

    assert (body["status"], body["version"], body["result_reason"]) == ("reviewing", 2, None)
    assert [entry["version"] for entry in body["history"]] == [1, 2]
    assert (
        db_session.scalar(
            select(InspectionRequest.version).where(InspectionRequest.id == uuid.UUID(request_id))
        )
        == 3
    )


# ---- AC-2: 보류·허용되지 않는 전환 ----


@pytest.mark.parametrize("result", RESULTS)
def test_reviewing_to_on_hold_with_any_result(
    client: TestClient, db_session: Session, root: Tokens, request_id: str, result: str
) -> None:
    _review(client, root, request_id)

    on_hold = ok(
        put_status(
            client,
            root,
            request_id,
            status="on_hold",
            result=result,
            result_reason="현장 확인 뒤 결정",
            version=2,
        )
    )

    assert (on_hold["status"], on_hold["result"], on_hold["result_reason"]) == (
        "on_hold",
        result,
        "현장 확인 뒤 결정",
    )
    assert on_hold["version"] == 3
    assert [entry["to_status"] for entry in on_hold["history"]] == [
        "received",
        "reviewing",
        "on_hold",
    ]
    row = _row(db_session, request_id)
    assert (row.status, row.result, row.version) == ("on_hold", result, 3)


@pytest.mark.parametrize("result", RESULTS)
def test_done_accepts_any_result(
    client: TestClient, root: Tokens, request_id: str, result: str
) -> None:
    _review(client, root, request_id)

    done = _close(client, root, request_id, status="done", result=result)

    assert (done["status"], done["result"]) == ("done", result)


def test_result_reason_of_500_chars_is_200(
    client: TestClient, root: Tokens, request_id: str
) -> None:
    _review(client, root, request_id)
    reason = "가" * 500

    done = ok(
        put_status(
            client,
            root,
            request_id,
            status="done",
            result="site_check_needed",
            result_reason=f"  {reason}  ",
            version=2,
        )
    )

    assert done["result_reason"] == reason


def _bring_to(client: TestClient, root: Tokens, request_id: str, state: str) -> int:
    """요청을 `state`로 만들고 그 version을 돌려준다."""
    if state == "received":
        return 1
    _review(client, root, request_id)
    if state == "reviewing":
        return 2
    _close(client, root, request_id, status=state, result="on_hold")
    return 3


def _target_body(target: str, version: int) -> dict[str, Any]:
    if target == "reviewing":
        return {"status": target, "version": version}
    return {
        "status": target,
        "result": "collection_needed",
        "result_reason": "사유",
        "version": version,
    }


@pytest.mark.parametrize(
    ("state", "target"),
    [
        ("received", "done"),
        ("received", "on_hold"),
        ("reviewing", "reviewing"),
        ("done", "reviewing"),
        ("done", "on_hold"),
        ("done", "done"),
        ("on_hold", "reviewing"),
        ("on_hold", "done"),
        ("on_hold", "on_hold"),
    ],
)
def test_disallowed_transition_is_409_with_current(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    request_id: str,
    clock: FakeClock,
    state: str,
    target: str,
) -> None:
    version = _bring_to(client, root, request_id, state)
    clock.advance(minutes=1)
    before = _snapshot(db_session, request_id)

    response = put_status(client, root, request_id, **_target_body(target, version))

    current = _conflict(response, INVALID_TRANSITION)
    assert current == _list_item(client, root, request_id)
    assert (current["status"], current["version"]) == (state, version)
    assert _snapshot(db_session, request_id) == before


# ---- AC-3: version 불일치 ----


def test_stale_version_is_409_with_current(
    client: TestClient, db_session: Session, root: Tokens, request_id: str
) -> None:
    _review(client, root, request_id)
    before = _snapshot(db_session, request_id)

    response = put_status(client, root, request_id, **_target_body("done", 1))

    current = _conflict(response, VERSION_CONFLICT)
    assert current == _list_item(client, root, request_id)
    assert (current["status"], current["result"], current["version"]) == ("reviewing", None, 2)
    assert current["processed_by"]["login_id"] == "root01"
    assert _snapshot(db_session, request_id) == before


def test_future_version_is_409(
    client: TestClient, db_session: Session, root: Tokens, request_id: str
) -> None:
    before = _snapshot(db_session, request_id)

    response = put_status(client, root, request_id, status="reviewing", version=2)

    current = _conflict(response, VERSION_CONFLICT)
    assert (current["status"], current["version"]) == ("received", 1)
    assert _snapshot(db_session, request_id) == before


@pytest.mark.parametrize(("state", "target"), [("reviewing", "reviewing"), ("done", "reviewing")])
def test_version_conflict_comes_before_invalid_transition(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    request_id: str,
    state: str,
    target: str,
) -> None:
    version = _bring_to(client, root, request_id, state)
    before = _snapshot(db_session, request_id)

    response = put_status(client, root, request_id, **_target_body(target, version - 1))

    current = _conflict(response, VERSION_CONFLICT)
    assert (current["status"], current["version"]) == (state, version)
    assert _snapshot(db_session, request_id) == before


# ---- AC-4: 입력 오류 400·없는 요청 404 ----

_DONE = {"status": "done", "result": "collection_needed", "result_reason": "사유", "version": 1}


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({**_DONE, "status": "received"}, "status"),
        ({**_DONE, "status": "closed"}, "status"),
        ({key: value for key, value in _DONE.items() if key != "status"}, "status"),
        ({**_DONE, "status": None}, "status"),
        ({key: value for key, value in _DONE.items() if key != "version"}, "version"),
        ({**_DONE, "version": 0}, "version"),
        ({**_DONE, "version": -1}, "version"),
        ({**_DONE, "version": "abc"}, "version"),
        ({**_DONE, "version": 1.5}, "version"),
        ({**_DONE, "version": None}, "version"),
        # version은 JSON 정수만(엄격): 불리언·숫자 문자열·정수 값의 소수도 거부
        ({**_DONE, "version": True}, "version"),
        ({**_DONE, "version": "1"}, "version"),
        ({**_DONE, "version": 1.0}, "version"),
        ({key: value for key, value in _DONE.items() if key != "result"}, "result"),
        ({**_DONE, "result": None}, "result"),
        ({**_DONE, "status": "on_hold", "result": None}, "result"),
        ({**_DONE, "result": "fixed"}, "result"),
        ({key: value for key, value in _DONE.items() if key != "result_reason"}, "result_reason"),
        ({**_DONE, "result_reason": None}, "result_reason"),
        ({**_DONE, "result_reason": "   "}, "result_reason"),
        ({**_DONE, "result_reason": ""}, "result_reason"),
        ({**_DONE, "result_reason": "가" * 501}, "result_reason"),
        ({**_DONE, "status": "on_hold", "result_reason": "   "}, "result_reason"),
        ({**_DONE, "result_reason": 1}, "result_reason"),
        ({"status": "reviewing", "result": "on_hold", "version": 1}, "result"),
        ({"status": "reviewing", "result_reason": "사유", "version": 1}, "result_reason"),
        ({"status": "reviewing", "result_reason": "   ", "version": 1}, "result_reason"),
        ({"status": "reviewing", "version": 1, "memo": "x"}, "memo"),
    ],
)
def test_bad_body_is_400(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    request_id: str,
    body: dict[str, Any],
    field: str,
) -> None:
    before = _snapshot(db_session, request_id)

    response = put_status(client, root, request_id, **body)

    assert bad_request(response) == ("VALIDATION_ERROR", field)
    assert set(response.json()) == {"code", "message", "field"}
    assert _snapshot(db_session, request_id) == before


def test_non_json_body_is_400(client: TestClient, root: Tokens, request_id: str) -> None:
    response = call(
        client,
        root,
        "PUT",
        f"/api/v1/admin/requests/{request_id}/status",
        content=b"not json",
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 400
    assert response.json()["code"] == "VALIDATION_ERROR"


def test_bad_path_is_400_and_missing_request_is_404(
    client: TestClient, db_session: Session, root: Tokens, request_id: str
) -> None:
    before = _snapshot(db_session, request_id)

    response = put_status(client, root, "not-a-uuid", status="reviewing", version=1)
    assert bad_request(response) == ("VALIDATION_ERROR", "request_id")

    missing = put_status(client, root, uuid.uuid4(), status="reviewing", version=1)
    assert missing.status_code == 404
    assert missing.json() == NOT_FOUND
    assert _snapshot(db_session, request_id) == before


# ---- AC-5: 권한 ----


def test_user_is_403_and_anonymous_is_401(
    client: TestClient, db_session: Session, user: Tokens, request_id: str
) -> None:
    before = _snapshot(db_session, request_id)

    response = put_status(client, user, request_id, status="reviewing", version=1)
    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert put_status(client, None, request_id, status="reviewing", version=1).status_code == 401
    assert _snapshot(db_session, request_id) == before


def test_revoking_status_action_is_403_but_read_stays(
    client: TestClient, db_session: Session, root: Tokens, request_id: str
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    assert put_action(client, root, "admin", "admin_requests", "status", False).status_code == 200
    before = _snapshot(db_session, request_id)

    response = put_status(client, admin, request_id, status="reviewing", version=1)

    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert post_list(client, admin).status_code == 200
    assert get_detail(client, admin, request_id).status_code == 200
    assert _snapshot(db_session, request_id) == before
    # 다른 관리자 역할은 그대로 바꿀 수 있다
    assert _review(client, mid, request_id)["processed_by"]["login_id"] == "mid01"
    # 매 요청 DB에서 읽으므로(K10) 다시 주면 바로 바꿀 수 있다
    assert put_action(client, root, "admin", "admin_requests", "status", True).status_code == 200
    _close(client, admin, request_id)


@pytest.mark.parametrize("role", [RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_default_admin_roles_can_change_status(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    request_id: str,
    role: RoleCode,
) -> None:
    tokens = root if role is RoleCode.SUPER_ADMIN else login_as(client, db_session, role)

    assert _review(client, tokens, request_id)["version"] == 2


# ---- AC-7: 완료·보류 뒤 새 요청, 사용자 화면 반영 ----


def _bin_detail(client: TestClient, tokens: Tokens) -> dict[str, Any]:
    response = post_detail(client, tokens, USER_BASE, period_start=DAY28_TEXT, bin_id=BIN)
    return ok(response)["inspection"]


def _has_open(client: TestClient, tokens: Tokens) -> bool:
    response = post_bin_list(
        client, tokens, USER_BASE, period_start=DAY28_TEXT, tab="all", keyword=BIN
    )
    [row] = [item for item in ok(response)["result"]["items"] if item["bin_id"] == BIN]
    return row["has_open_request"]


@pytest.mark.parametrize("closed", ["done", "on_hold"])
def test_closed_request_allows_new_request_and_user_sees_result(
    client: TestClient,
    root: Tokens,
    user: Tokens,
    request_id: str,
    clock: FakeClock,
    closed: str,
) -> None:
    reviewing = _review(client, root, request_id)
    # 검토 중은 아직 처리 중이다
    blocked = post_request(client, user, bin_id=BIN, reason="또 찼습니다.")
    assert blocked.status_code == 409
    assert blocked.json()["code"] == "INSPECTION_REQUEST_OPEN"
    assert _has_open(client, user) is True
    [mine] = _bin_detail(client, user)["my_requests"]
    assert (mine["status"], mine["processed_at"]) == ("reviewing", reviewing["processed_at"])

    clock.advance(minutes=3)
    _close(client, root, request_id, status=closed, result="site_check_needed")

    inspection = _bin_detail(client, user)
    assert inspection["has_open_request"] is False
    assert _has_open(client, user) is False
    [mine] = inspection["my_requests"]
    assert mine["request_id"] == request_id
    assert (mine["status"], mine["result"], mine["result_reason"]) == (
        closed,
        "site_check_needed",
        "처리함",
    )
    assert mine["processed_at"] == text(clock.now)

    clock.advance(minutes=1)
    again = post_request(client, user, bin_id=BIN, reason="또 찼습니다.")
    assert again.status_code == 201, again.text
    assert _has_open(client, user) is True
    statuses = [item["status"] for item in _bin_detail(client, user)["my_requests"]]
    assert statuses == ["received", closed]


def test_other_errors_keep_error_response_shape(
    client: TestClient, root: Tokens, request_id: str
) -> None:
    missing = get_detail(client, root, uuid.uuid4())
    assert set(missing.json()) == {"code", "message"}
    assert "current" not in post_list(client, root, status="closed").json()


def test_history_count_grows_only_on_success(
    client: TestClient, db_session: Session, root: Tokens, request_id: str, clock: FakeClock
) -> None:
    assert _history_count(db_session, request_id) == 1
    _review(client, root, request_id)
    assert _history_count(db_session, request_id) == 2
    put_status(client, root, request_id, status="reviewing", version=2)  # 409
    put_status(client, root, request_id, status="done", version=2)  # 400
    assert _history_count(db_session, request_id) == 2
    clock.advance(minutes=1)
    _close(client, root, request_id)
    assert _history_count(db_session, request_id) == 3
