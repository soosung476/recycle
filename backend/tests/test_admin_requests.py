"""관리자 조치 요청 목록·상세(스토리 ⑧-1 AC-1~AC-7, 명세 '관리자 요청 처리와 권한 이력', 7.4절 R4).

요청은 사용자 API로 등록하거나 DB에 직접 넣는다(서로 다른 구역·요청자·상태). master는 샘플 120개
수거함이다.
"""

import uuid
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import update
from sqlalchemy.orm import Session

from app.core.ids import uuid7
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.constants import RoleCode
from app.members.models import Member
from app.raw_data.models import RawBin
from app.results.models import ResultBinLatest
from app.results.router import upload_rate_limit_enabled
from tests.admin_request_support import (
    LIST_URL,
    get_detail,
    insert_request,
    post_list,
    text,
)
from tests.auth_support import FakeClock, Tokens, make_member, reload_member
from tests.bin_support import assign_zones, expected_row, latest_rows, post_request
from tests.dashboard_support import START, apply_folder, bad_request, master_bin, ok
from tests.permission_support import FORBIDDEN, LOGIN_IDS, call, login_as, put_action
from tests.result_support import DAY28, DAY29, load_real_master

T0 = datetime(2026, 12, 1, 10, 0, 0)
ITEM_FIELDS = {
    "request_id",
    "bin_id",
    "bin_name",
    "zone_id",
    "zone_name",
    "reason",
    "status",
    "result",
    "result_reason",
    "requester",
    "created_at",
    "updated_at",
    "processed_by",
    "processed_at",
    "version",
}
NOT_FOUND = {"code": "INSPECTION_REQUEST_NOT_FOUND", "message": "점검 요청을 찾을 수 없습니다."}


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None, clock: FakeClock) -> Tokens:
    clock.now = START
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def user(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    tokens = login_as(client, db_session, RoleCode.USER)
    assign_zones(client, db_session, root, ["PZ001"])
    return tokens


def _member(db: Session, login_id: str) -> Member:
    return reload_member(db, login_id)


def _ref(member: Member) -> dict[str, Any]:
    return {
        "member_id": str(member.id),
        "login_id": member.login_id,
        "display_name": member.display_name,
    }


def _ids(page: dict[str, Any]) -> list[str]:
    return [item["request_id"] for item in page["items"]]


# ---- AC-1: 권한 ----


def _statuses(client: TestClient, tokens: Tokens | None, request_id: Any) -> list[int]:
    return [
        post_list(client, tokens).status_code,
        get_detail(client, tokens, request_id).status_code,
    ]


def test_default_admin_roles_can_read(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    admin = login_as(client, db_session, RoleCode.ADMIN)
    request = insert_request(
        db_session, bin_id="B001", requester_id=_member(db_session, "root01").id, created_at=T0
    )

    for tokens in (root, mid, admin):
        page = ok(post_list(client, tokens))
        assert set(page) == {"items", "total", "page", "size"}
        assert (page["total"], page["page"], page["size"]) == (1, 1, 20)
        assert _statuses(client, tokens, request.id) == [200, 200]


def test_user_role_is_403_and_anonymous_is_401(
    client: TestClient, db_session: Session, user: Tokens
) -> None:
    request = insert_request(
        db_session, bin_id="B001", requester_id=_member(db_session, "user01").id, created_at=T0
    )

    assert _statuses(client, user, request.id) == [403, 403]
    assert post_list(client, user).json() == FORBIDDEN
    assert _statuses(client, None, request.id) == [401, 401]
    # 형식이 틀린 ID도 권한 검사가 먼저다
    assert get_detail(client, user, "not-a-uuid").status_code == 403


def test_revoking_admin_requests_read_is_403_for_that_role_only(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    request = insert_request(
        db_session, bin_id="B001", requester_id=_member(db_session, "root01").id, created_at=T0
    )

    assert put_action(client, root, "admin", "admin_requests", "read", False).status_code == 200

    assert _statuses(client, admin, request.id) == [403, 403]
    assert get_detail(client, admin, request.id).json() == FORBIDDEN
    assert _statuses(client, mid, request.id) == [200, 200]

    # 매 요청 DB에서 읽으므로(K10) 다시 주면 바로 200
    assert put_action(client, root, "admin", "admin_requests", "read", True).status_code == 200
    assert _statuses(client, admin, request.id) == [200, 200]


# ---- AC-2: 전체 구역·정렬·필터·페이지 ----


@pytest.fixture
def many(db_session: Session, user: Tokens) -> dict[str, InspectionRequest]:
    """서로 다른 구역·요청자·상태의 요청 6건."""
    user01 = _member(db_session, "user01").id
    user02 = make_member(db_session, "user02", display_name="둘째").id
    root_id = _member(db_session, "root01").id
    same = T0 + timedelta(hours=3)
    # 같은 created_at의 두 요청: id가 큰 쪽이 먼저(id는 ORDER 확인용으로 직접 정함)
    low, high = sorted([uuid7(), uuid7()])
    return {
        "a": insert_request(db_session, bin_id="B001", requester_id=user01, created_at=T0),
        "b": insert_request(
            db_session,
            bin_id="B010",
            requester_id=user02,
            created_at=T0 + timedelta(hours=1),
            status="reviewing",
        ),
        "c": insert_request(
            db_session,
            bin_id="B050",
            requester_id=user02,
            created_at=T0 + timedelta(hours=2),
            status="done",
            result="collection_needed",
            result_reason="수거 완료",
            processed_by_id=root_id,
            processed_at=T0 + timedelta(hours=4),
        ),
        "d_low": insert_request(
            db_session,
            bin_id="B100",
            requester_id=user01,
            created_at=same,
            status="on_hold",
            result="on_hold",
            processed_by_id=root_id,
            processed_at=same,
            request_id=low,
        ),
        "d_high": insert_request(
            db_session,
            bin_id="B001",
            requester_id=user01,
            created_at=same,
            status="done",
            result="site_check_needed",
            processed_by_id=root_id,
            processed_at=same,
            request_id=high,
        ),
        "e": insert_request(
            db_session, bin_id="B120", requester_id=user02, created_at=T0 - timedelta(days=1)
        ),
    }


def test_list_shows_all_zones_newest_first(
    client: TestClient, root: Tokens, many: dict[str, InspectionRequest]
) -> None:
    page = ok(post_list(client, root))

    expected = ["d_high", "d_low", "c", "b", "a", "e"]
    assert _ids(page) == [str(many[key].id) for key in expected]
    assert page["total"] == 6
    zones = {item["zone_id"] for item in page["items"]}
    assert len(zones) >= 4  # 여러 구역(관리자는 담당 구역 제한 없음)


@pytest.mark.parametrize(
    ("status", "keys"),
    [
        ("received", ["a", "e"]),
        ("reviewing", ["b"]),
        ("done", ["d_high", "c"]),
        ("on_hold", ["d_low"]),
        (None, ["d_high", "d_low", "c", "b", "a", "e"]),
    ],
)
def test_status_filter(
    client: TestClient,
    root: Tokens,
    many: dict[str, InspectionRequest],
    status: str | None,
    keys: list[str],
) -> None:
    page = ok(post_list(client, root, status=status))

    assert _ids(page) == [str(many[key].id) for key in keys]
    assert page["total"] == len(keys)
    assert all(status is None or item["status"] == status for item in page["items"])


@pytest.mark.parametrize(
    ("keyword", "keys"),
    [
        ("b001", ["d_high", "a"]),  # bin_id 대소문자 무시
        ("  B12  ", ["e"]),  # 앞뒤 공백 제거
        ("운정3동", ["c"]),  # bin_name 부분 일치
        ("   ", ["d_high", "d_low", "c", "b", "a", "e"]),  # 빈 값은 조건 없음
        ("%", []),  # 문자 그대로(와일드카드 아님)
        ("_", []),
        ("B_01", []),
    ],
)
def test_keyword_filter(
    client: TestClient,
    root: Tokens,
    many: dict[str, InspectionRequest],
    keyword: str,
    keys: list[str],
) -> None:
    page = ok(post_list(client, root, keyword=keyword))

    assert _ids(page) == [str(many[key].id) for key in keys]
    assert page["total"] == len(keys)


def test_keyword_matches_percent_and_underscore_literally(
    client: TestClient, db_session: Session, root: Tokens, many: dict[str, InspectionRequest]
) -> None:
    # bin_name에 %·_가 든 수거함을 하나 만든다(테스트 트랜잭션 안에서만)
    db_session.execute(
        update(RawBin).where(RawBin.bin_id == "B010").values(bin_name="특수 50%_수거함")
    )
    db_session.commit()

    for keyword in ("50%_", "%", "_", "50%_수거"):
        page = ok(post_list(client, root, keyword=keyword))
        assert _ids(page) == [str(many["b"].id)], keyword
    assert ok(post_list(client, root, keyword="50x_"))["total"] == 0
    # status와 keyword를 함께
    assert ok(post_list(client, root, keyword="%", status="received"))["total"] == 0


def test_paging(client: TestClient, root: Tokens, many: dict[str, InspectionRequest]) -> None:
    page = ok(post_list(client, root, page=2, size=4))

    assert (page["total"], page["page"], page["size"]) == (6, 2, 4)
    assert _ids(page) == [str(many["a"].id), str(many["e"].id)]
    beyond = ok(post_list(client, root, page=3, size=4))
    assert (beyond["items"], beyond["total"], beyond["page"]) == ([], 6, 3)
    assert ok(post_list(client, root, size=100))["total"] == 6
    assert ok(post_list(client, root, page=100000))["items"] == []


def test_empty_list(client: TestClient, root: Tokens) -> None:
    assert ok(post_list(client, root)) == {"items": [], "total": 0, "page": 1, "size": 20}


# ---- AC-3: 입력 오류 ----


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"status": "open"}, "status"),
        ({"status": "RECEIVED"}, "status"),
        ({"keyword": "k" * 51}, "keyword"),
        ({"keyword": 1}, "keyword"),
        ({"page": 0}, "page"),
        ({"page": 100001}, "page"),
        ({"size": 0}, "size"),
        ({"size": 101}, "size"),
        ({"zone_id": "PZ001"}, "zone_id"),
        ({"sort": "created_at"}, "sort"),
    ],
)
def test_bad_list_input_is_400(
    client: TestClient, root: Tokens, body: dict[str, Any], field: str
) -> None:
    assert bad_request(post_list(client, root, **body)) == ("VALIDATION_ERROR", field)


def test_keyword_of_50_chars_is_200(client: TestClient, root: Tokens) -> None:
    assert ok(post_list(client, root, keyword="k" * 50))["total"] == 0


def test_non_object_body_is_400(client: TestClient, root: Tokens) -> None:
    response = call(client, root, "POST", LIST_URL, json=[1])

    assert response.status_code == 400
    assert response.json()["code"] == "VALIDATION_ERROR"


# ---- AC-4: 행 필드 ----


def test_rows_carry_all_fields_and_members(
    client: TestClient, db_session: Session, root: Tokens, user: Tokens
) -> None:
    requester = _member(db_session, "user01")
    processor = _member(db_session, "root01")
    open_request = insert_request(
        db_session, bin_id="B004", requester_id=requester.id, created_at=T0, reason="넘칩니다"
    )
    done = insert_request(
        db_session,
        bin_id="B061",
        requester_id=requester.id,
        created_at=T0 + timedelta(minutes=5),
        updated_at=T0 + timedelta(minutes=30),
        status="done",
        result="site_check_needed",
        result_reason="현장 확인 예정",
        processed_by_id=processor.id,
        processed_at=T0 + timedelta(minutes=30),
        version=3,
    )

    items = ok(post_list(client, root))["items"]
    by_id = {item["request_id"]: item for item in items}
    master_open = master_bin("B004")
    assert by_id[str(open_request.id)] == {
        "request_id": str(open_request.id),
        "bin_id": "B004",
        "bin_name": master_open["bin_name"],
        "zone_id": master_open["zone_id"],
        "zone_name": master_open["zone_name"],
        "reason": "넘칩니다",
        "status": "received",
        "result": None,
        "result_reason": None,
        "requester": _ref(requester),
        "created_at": text(T0),
        "updated_at": text(T0),
        "processed_by": None,
        "processed_at": None,
        "version": 1,
    }
    master_done = master_bin("B061")
    assert by_id[str(done.id)] == {
        "request_id": str(done.id),
        "bin_id": "B061",
        "bin_name": master_done["bin_name"],
        "zone_id": master_done["zone_id"],
        "zone_name": master_done["zone_name"],
        "reason": "가득 찼습니다.",
        "status": "done",
        "result": "site_check_needed",
        "result_reason": "현장 확인 예정",
        "requester": _ref(requester),
        "created_at": text(T0 + timedelta(minutes=5)),
        "updated_at": text(T0 + timedelta(minutes=30)),
        "processed_by": _ref(processor),
        "processed_at": text(T0 + timedelta(minutes=30)),
        "version": 3,
    }

    # 상세도 목록 행 필드를 그대로 담는다
    for request, item in ((open_request, by_id[str(open_request.id)]), (done, by_id[str(done.id)])):
        detail = ok(get_detail(client, root, request.id))
        assert set(detail) == ITEM_FIELDS | {"bin", "latest", "history"}
        assert {key: detail[key] for key in ITEM_FIELDS} == item


def test_version_matches_db(client: TestClient, db_session: Session, root: Tokens) -> None:
    request = insert_request(
        db_session, bin_id="B002", requester_id=_member(db_session, "root01").id, created_at=T0
    )
    db_session.execute(
        update(InspectionRequest).where(InspectionRequest.id == request.id).values(version=7)
    )
    db_session.commit()

    assert ok(post_list(client, root))["items"][0]["version"] == 7
    assert ok(get_detail(client, root, request.id))["version"] == 7


def test_soft_deleted_members_are_still_shown(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    gone_user = make_member(db_session, "gone01", display_name="떠난 사용자")
    gone_admin = make_member(
        db_session, "gonead01", display_name="떠난 관리자", role=RoleCode.ADMIN
    )
    request = insert_request(
        db_session,
        bin_id="B003",
        requester_id=gone_user.id,
        created_at=T0,
        status="done",
        result="collection_needed",
        processed_by_id=gone_admin.id,
        processed_at=T0,
    )
    db_session.execute(
        update(Member).where(Member.id.in_([gone_user.id, gone_admin.id])).values(deleted_at=T0)
    )
    db_session.commit()

    [item] = ok(post_list(client, root))["items"]
    assert item["requester"] == _ref(gone_user)
    assert item["processed_by"] == _ref(gone_admin)
    detail = ok(get_detail(client, root, request.id))
    assert detail["requester"] == _ref(gone_user)
    assert detail["processed_by"] == _ref(gone_admin)
    assert detail["history"][0]["actor"] == _ref(gone_user)


# ---- AC-5: 상세의 bin·history ----


def test_detail_bin_and_history_of_user_request(
    client: TestClient, db_session: Session, root: Tokens, user: Tokens, clock: FakeClock
) -> None:
    created = post_request(client, user, bin_id="B004", reason="  넘칠 것 같습니다  ")
    assert created.status_code == 201, created.text
    request_id = created.json()["request_id"]
    requester = _member(db_session, LOGIN_IDS[RoleCode.USER])

    detail = ok(get_detail(client, root, request_id))

    assert detail["bin"] == {**master_bin("B004"), "bin_type": "종이팩"}
    assert detail["history"] == [
        {
            "action": "CREATE",
            "from_status": None,
            "to_status": "received",
            "result": None,
            "reason": "넘칠 것 같습니다",
            "version": 1,
            "actor": _ref(requester),
            "created_at": text(clock.now),
        }
    ]
    assert detail["requester"] == _ref(requester)
    assert detail["status"] == "received"
    assert detail["zone_id"] == "PZ001"


def test_detail_history_is_oldest_first(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    root_member = _member(db_session, "root01")
    request = insert_request(db_session, bin_id="B005", requester_id=root_member.id, created_at=T0)
    later = T0 + timedelta(hours=1)
    # 늦은 시각의 행을 먼저(작은 id로) 넣고, 같은 시각의 두 행은 id 오름차순이어야 한다
    low, high = sorted([uuid7(), uuid7()])
    for history_id, created_at, version in ((high, later, 3), (low, later, 2)):
        db_session.add(
            InspectionRequestHistory(
                id=history_id,
                request_id=request.id,
                actor_member_id=root_member.id,
                action="STATUS_CHANGE",
                from_status="received",
                to_status="reviewing",
                result=None,
                reason=f"v{version}",
                version=version,
                created_at=created_at,
            )
        )
    db_session.commit()

    history = ok(get_detail(client, root, request.id))["history"]

    assert [entry["version"] for entry in history] == [1, 2, 3]
    assert [entry["created_at"] for entry in history] == [text(T0), text(later), text(later)]
    assert history[1]["from_status"] == "received"
    assert history[1]["actor"] == _ref(root_member)


def test_detail_bin_uses_current_raw_bins(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    request = insert_request(
        db_session, bin_id="B010", requester_id=_member(db_session, "root01").id, created_at=T0
    )
    db_session.execute(
        update(RawBin).where(RawBin.bin_id == "B010").values(bin_name="바뀐 이름", threshold_pct=70)
    )
    db_session.commit()

    detail = ok(get_detail(client, root, request.id))

    assert detail["bin"]["bin_name"] == "바뀐 이름"
    assert detail["bin"]["threshold_pct"] == 70
    assert detail["bin_name"] == "바뀐 이름"


# ---- AC-6: 상세의 latest ----


def _expected_latest(folder: Any, bin_id: str) -> dict[str, Any]:
    [row] = [row for row in latest_rows(folder) if row["bin_id"] == bin_id]
    expected = expected_row(row)
    return {
        "period_start": row["period_start"],
        "period_end": row["period_end"],
        **{
            key: expected[key]
            for key in (
                "fill_pct",
                "excess_pct",
                "is_over_threshold",
                "measured_at",
                "last_collected_at",
            )
        },
    }


def _unknown_bin(folder: Any) -> str:
    return next(row["bin_id"] for row in latest_rows(folder) if row["fill_pct"] == "")


def test_latest_is_null_without_current_results(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    request = insert_request(
        db_session, bin_id="B004", requester_id=_member(db_session, "root01").id, created_at=T0
    )

    assert ok(get_detail(client, root, request.id))["latest"] is None


def test_latest_follows_most_recently_applied_period(
    client: TestClient, db_session: Session, root: Tokens, clock: FakeClock
) -> None:
    request = insert_request(
        db_session, bin_id="B004", requester_id=_member(db_session, "root01").id, created_at=T0
    )

    apply_folder(client, root, DAY28)
    clock.advance(minutes=1)
    apply_folder(client, root, DAY29)
    latest = ok(get_detail(client, root, request.id))["latest"]
    assert latest == _expected_latest(DAY29, "B004")
    assert latest["period_start"] == "2026-11-29 00:00:00"
    assert latest != _expected_latest(DAY28, "B004")
    assert isinstance(latest["fill_pct"], float)
    assert isinstance(latest["excess_pct"], float)


def test_latest_uses_applied_time_not_period_start(
    client: TestClient, db_session: Session, root: Tokens, clock: FakeClock
) -> None:
    request = insert_request(
        db_session, bin_id="B004", requester_id=_member(db_session, "root01").id, created_at=T0
    )

    apply_folder(client, root, DAY29)
    clock.advance(minutes=1)
    apply_folder(client, root, DAY28)

    latest = ok(get_detail(client, root, request.id))["latest"]
    assert latest == _expected_latest(DAY28, "B004")
    assert (latest["period_start"], latest["period_end"]) == (
        "2026-11-28 00:00:00",
        "2026-11-28 12:00:00",
    )


def test_latest_of_unknown_bin_has_null_numbers(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    bin_id = _unknown_bin(DAY28)
    request = insert_request(
        db_session, bin_id=bin_id, requester_id=_member(db_session, "root01").id, created_at=T0
    )
    apply_folder(client, root, DAY28)

    latest = ok(get_detail(client, root, request.id))["latest"]

    assert latest is not None
    assert latest == _expected_latest(DAY28, bin_id)
    assert (latest["fill_pct"], latest["excess_pct"], latest["is_over_threshold"]) == (
        None,
        None,
        None,
    )


def test_latest_is_null_when_period_has_no_row_for_bin(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    request = insert_request(
        db_session, bin_id="B004", requester_id=_member(db_session, "root01").id, created_at=T0
    )
    apply_folder(client, root, DAY28)
    db_session.execute(ResultBinLatest.__table__.delete().where(ResultBinLatest.bin_id == "B004"))
    db_session.commit()

    assert ok(get_detail(client, root, request.id))["latest"] is None


# ---- AC-7: 상세 오류·권한 ----


@pytest.mark.parametrize("bad_id", ["not-a-uuid", "1234", "B001"])
def test_detail_bad_uuid_is_400(client: TestClient, root: Tokens, bad_id: str) -> None:
    assert bad_request(get_detail(client, root, bad_id)) == ("VALIDATION_ERROR", "request_id")


def test_detail_unknown_id_is_404(client: TestClient, db_session: Session, root: Tokens) -> None:
    insert_request(
        db_session, bin_id="B001", requester_id=_member(db_session, "root01").id, created_at=T0
    )

    for unknown in (uuid7(), uuid.uuid4()):
        response = get_detail(client, root, unknown)
        assert response.status_code == 404
        assert response.json() == NOT_FOUND
