"""결과 묶음 반영(스토리 ⑥-2 AC-2~AC-6·AC-8, 명세 7.3절 '반영'·'재반영'·'최신 Excel 표시와 이전
업로드 기록', 5절 '전처리 결과 관리', 8절 '반영·재반영').

샘플 master.csv를 테스트 스키마에 적재하고 `SYNCBOX_결과/` 파일(또는 그 복사본을 메모리에서 바꾼
파일)로 준비된 묶음을 만들어 반영한다. 동시 반영은 `test_results_apply_concurrency.py`에 있다.
"""

from contextlib import nullcontext
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.core import scheduler as scheduler_module
from app.jobs import register_jobs
from app.members.constants import RoleCode
from app.raw_data.models import RawBin
from app.results import apply as apply_module
from app.results import repository as results_repository
from app.results.apply import cleanup_contents_job, delete_superseded_contents
from app.results.models import ResultBatchHistory, ResultBinHourly, ResultBinLatest
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import FakeClock, Tokens, login
from tests.permission_support import FORBIDDEN, LOGIN_IDS, call, login_as, put_action
from tests.result_support import (
    ACTIVE,
    BATCHES,
    DAY28,
    DAY28_START,
    DAY29,
    DAY29_START,
    HOURLY_SEARCH,
    LATEST_SEARCH,
    active_record,
    applied,
    apply,
    batch_record,
    batch_url,
    created,
    history_actions,
    latest_csv_with_fill,
    load_real_master,
    read_csv,
    ready_batch,
    result_counts,
    result_row_count,
    result_row_ids,
    upload,
    upload_content,
    upload_file,
    upload_record,
)

LATEST_XLSX = DAY28 / "bin_latest.xlsx"
HOURLY_XLSX = DAY28 / "bin_hourly.xlsx"
LATEST_CSV = DAY28 / "bin_latest.csv"
HOURLY_CSV = DAY28 / "bin_hourly.csv"
BATCH_NOT_FOUND = {"code": "BATCH_NOT_FOUND", "message": "업로드 묶음을 찾을 수 없습니다."}
START = datetime(2026, 12, 4, 9, 0, 0)
TYPES = ("bin_latest", "bin_hourly")


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def at_start(clock: FakeClock) -> FakeClock:
    clock.now = START
    return clock


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None, at_start: FakeClock) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _kst(value: datetime) -> str:
    return value.strftime("%Y-%m-%d %H:%M:%S")


def _upload_ids(view: dict[str, Any]) -> dict[str, str]:
    return {kind: view["files"][kind]["upload_id"] for kind in TYPES}


def _latest_count(db: Session, period_start: datetime, *conditions: Any) -> int:
    query = (
        select(func.count())
        .select_from(ResultBinLatest)
        .where(ResultBinLatest.period_start == period_start, *conditions)
    )
    return int(db.scalar(query) or 0)


def _latest_row(db: Session, period_start: datetime, bin_id: str) -> ResultBinLatest:
    query = select(ResultBinLatest).where(
        ResultBinLatest.period_start == period_start, ResultBinLatest.bin_id == bin_id
    )
    row = db.scalar(query.execution_options(populate_existing=True))
    assert row is not None
    return row


def _row_ids(db: Session, period_start: datetime) -> tuple[set[Any], set[Any]]:
    return (
        result_row_ids(db, ResultBinLatest, period_start),
        result_row_ids(db, ResultBinHourly, period_start),
    )


def _history(db: Session, batch_id: str) -> list[ResultBatchHistory]:
    query = (
        select(ResultBatchHistory)
        .where(ResultBatchHistory.batch_id == batch_id)
        .order_by(ResultBatchHistory.id)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def _active_files(client: TestClient, tokens: Tokens) -> list[dict[str, Any]]:
    response = call(client, tokens, "GET", ACTIVE)
    assert response.status_code == 200, response.text
    return response.json()["periods"]


def _not_ready(response: Any) -> str:
    assert response.status_code == 400, response.text
    body = response.json()
    assert body["code"] == "BATCH_NOT_READY"
    return str(body["message"])


# ---- AC-2: 실제 파일 반영 ----


def test_applying_11_28_xlsx_pair_stores_rows_and_current_files(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    first = created(upload_file(client, root, LATEST_XLSX))
    at_start.advance(minutes=1)
    batch = created(upload_file(client, root, HOURLY_XLSX, batch_id=first["batch_id"]))
    assert batch["files"]["bin_latest"]["same_as_active"] is None  # 아직 현재 결과가 없다
    at_start.advance(minutes=1)

    body = applied(apply(client, root, batch["batch_id"]))

    assert body["outcome"] == "applied"
    assert body["files"] == [
        {"result_type": "bin_latest", "reused": False},
        {"result_type": "bin_hourly", "reused": False},
    ]
    view = body["batch"]
    assert (view["batch_id"], view["status"], view["ready"]) == (
        batch["batch_id"],
        "applied",
        False,
    )
    assert [view["files"][kind]["same_as_active"] for kind in TYPES] == [True, True]
    # 최신 상태 120행: 미확인(fill_pct·is_over_threshold·measured_at 모두 NULL) 12행, 초과 10행
    assert result_row_count(db_session, ResultBinLatest, DAY28_START) == 120
    assert _latest_count(db_session, DAY28_START, ResultBinLatest.fill_pct.is_(None)) == 12
    unconfirmed = (
        ResultBinLatest.fill_pct.is_(None),
        ResultBinLatest.is_over_threshold.is_(None),
        ResultBinLatest.measured_at.is_(None),
    )
    assert _latest_count(db_session, DAY28_START, *unconfirmed) == 12
    assert _latest_count(db_session, DAY28_START, ResultBinLatest.is_over_threshold == 1) == 10
    assert _latest_count(db_session, DAY28_START, ResultBinLatest.is_over_threshold == 0) == 98
    assert result_row_count(db_session, ResultBinHourly, DAY28_START) == 344

    record = active_record(db_session, DAY28_START)
    assert record is not None
    ids = _upload_ids(batch)
    assert str(record.batch_id) == batch["batch_id"]
    assert (str(record.bin_latest_upload_id), str(record.bin_hourly_upload_id)) == (
        ids["bin_latest"],
        ids["bin_hourly"],
    )
    # 묶음 순서 키 = 두 번째 유효 파일(bin_hourly)의 (업로드 시각, 업로드 ID)
    assert (record.order_uploaded_at, str(record.order_upload_id)) == (
        START + timedelta(minutes=1),
        ids["bin_hourly"],
    )
    assert record.applied_at == START + timedelta(minutes=2)
    assert record.period_end == datetime(2026, 11, 28, 12, 0, 0)
    for kind, path in (("bin_latest", LATEST_XLSX), ("bin_hourly", HOURLY_XLSX)):
        current = upload_record(db_session, ids[kind])
        assert (current.status, current.file_name) == ("APPLIED", path.name)
        assert upload_content(db_session, ids[kind]) == path.read_bytes()  # 현재 파일 내용 유지
    assert batch_record(db_session, batch["batch_id"]).status == "APPLIED"

    b001 = _latest_row(db_session, DAY28_START, "B001")
    assert (b001.zone_id, b001.zone_name, b001.bin_name, b001.bin_type) == (
        "PZ001",
        "금촌2동 행정복지센터",
        "금촌2동 행정복지센터 실습 1호",
        "종이팩",
    )
    assert (b001.measured_at, b001.last_collected_at) == (datetime(2026, 9, 24, 22, 0, 0), None)
    assert (b001.fill_pct, b001.threshold_pct, b001.is_over_threshold) == (
        Decimal("55.17"),
        Decimal("80"),
        0,
    )
    assert str(b001.upload_id) == ids["bin_latest"]
    b018 = _latest_row(db_session, DAY28_START, "B018")  # 미확인 수거함
    assert (b018.fill_pct, b018.is_over_threshold, b018.measured_at) == (None, None, None)
    assert b018.last_collected_at == datetime(2026, 11, 28, 11, 51, 57)

    assert _active_files(client, root) == [
        {
            "period_start": "2026-11-28 00:00:00",
            "period_end": "2026-11-28 12:00:00",
            "applied_at": _kst(START + timedelta(minutes=2)),
            "uploaded_at": _kst(START + timedelta(minutes=1)),
            "files": [
                {
                    "result_type": "bin_latest",
                    "pin_name": "pin_result",
                    "file_name": "bin_latest.xlsx",
                    "file_format": "xlsx",
                    "uploaded_at": _kst(START),
                    "row_count": 120,
                },
                {
                    "result_type": "bin_hourly",
                    "pin_name": "pin_result",
                    "file_name": "bin_hourly.xlsx",
                    "file_format": "xlsx",
                    "uploaded_at": _kst(START + timedelta(minutes=1)),
                    "row_count": 344,
                },
            ],
        }
    ]


def test_second_period_keeps_first_period_and_active_lists_newest_first(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    applied(apply(client, root, ready_batch(client, root, DAY28, "xlsx")["batch_id"]))
    day28_ids = _row_ids(db_session, DAY28_START)
    day28_b001 = _latest_row(db_session, DAY28_START, "B001").fill_pct
    at_start.advance(hours=1)
    second = ready_batch(client, root, DAY29, "csv")

    body = applied(apply(client, root, second["batch_id"]))

    assert body["outcome"] == "applied"
    assert result_row_count(db_session, ResultBinLatest, DAY29_START) == 120
    assert result_row_count(db_session, ResultBinHourly, DAY29_START) == 306
    assert _row_ids(db_session, DAY28_START) == day28_ids  # 다른 기간은 그대로
    assert _latest_row(db_session, DAY28_START, "B001").fill_pct == day28_b001
    periods = _active_files(client, root)
    assert [period["period_start"] for period in periods] == [
        "2026-11-29 00:00:00",
        "2026-11-28 00:00:00",
    ]
    assert [file["file_name"] for file in periods[0]["files"]] == [
        "bin_latest.csv",
        "bin_hourly.csv",
    ]
    assert [file["file_name"] for file in periods[1]["files"]] == [
        "bin_latest.xlsx",
        "bin_hourly.xlsx",
    ]
    assert periods[0]["uploaded_at"] == _kst(START + timedelta(hours=1))


def test_batch_with_one_file_is_not_ready(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    batch_id = created(upload_file(client, root, LATEST_XLSX))["batch_id"]

    message = _not_ready(apply(client, root, batch_id))

    assert "bin_hourly" in message
    assert batch_record(db_session, batch_id).status == "PENDING"
    assert set(result_counts(db_session).values()) == {0}


def test_batch_with_invalid_file_is_not_ready(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    batch_id = created(upload_file(client, root, LATEST_XLSX))["batch_id"]
    broken = HOURLY_CSV.read_text(encoding="utf-8").replace('"68.6"', '"x"', 1)
    view = created(
        upload(client, root, broken.encode(), "bin_hourly.csv", "bin_hourly", batch_id=batch_id)
    )
    assert view["files"]["bin_hourly"]["valid"] is False
    assert view["files"]["bin_hourly"]["same_as_active"] is None  # 오류가 있는 업로드는 null

    message = _not_ready(apply(client, root, batch_id))

    assert "bin_hourly(오류 1건)" in message
    assert "bin_latest" not in message
    assert batch_record(db_session, batch_id).status == "PENDING"
    assert set(result_counts(db_session).values()) == {0}


def test_revalidation_against_current_master_rejects_and_changes_nothing(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    batch = ready_batch(client, root, DAY28, "xlsx")
    ids = _upload_ids(batch)
    # 업로드 뒤 master가 바뀌어 B001의 기준 구역이 달라졌다
    db_session.execute(update(RawBin).where(RawBin.bin_id == "B001").values(zone_id="PZ099"))
    db_session.commit()

    message = _not_ready(apply(client, root, batch["batch_id"]))

    assert "bin_latest" in message
    assert "2행 zone_id" in message
    assert batch_record(db_session, batch["batch_id"]).status == "PENDING"
    for kind, path in (("bin_latest", LATEST_XLSX), ("bin_hourly", HOURLY_XLSX)):
        assert upload_record(db_session, ids[kind]).status == "PENDING"
        assert upload_content(db_session, ids[kind]) == path.read_bytes()
    assert set(result_counts(db_session).values()) == {0}
    assert history_actions(db_session, batch["batch_id"])[-1] == "ADD_FILE"


def test_apply_is_404_unless_own_open_pending_batch(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    mids = ready_batch(client, mid, DAY28, "xlsx")["batch_id"]
    done = ready_batch(client, root, DAY28, "xlsx")["batch_id"]
    applied(apply(client, root, done))
    cancelled = ready_batch(client, root, DAY29, "xlsx")["batch_id"]
    call(client, root, "POST", f"{batch_url(cancelled)}/cancel")
    at_start.advance(hours=1)
    stale = ready_batch(client, root, DAY29, "csv")["batch_id"]
    unknown = "01900000-0000-7000-8000-000000000000"

    responses = {
        "other_admin": apply(client, root, mids),
        "unknown": apply(client, root, unknown),
        "already_applied": apply(client, root, done),
        "cancelled": apply(client, root, cancelled),
    }
    at_start.advance(hours=24)  # stale 묶음의 만료 시각(생성 + 24시간)
    root_again = login(client, LOGIN_IDS[RoleCode.SUPER_ADMIN], admin=True)
    responses["expired"] = apply(client, root_again, stale)

    for name, response in responses.items():
        assert response.status_code == 404, (name, response.text)
        assert response.json() == BATCH_NOT_FOUND
    assert batch_record(db_session, mids).status == "PENDING"
    assert batch_record(db_session, stale).status == "PENDING"
    assert apply(client, root_again, "abc").status_code == 400


# ---- AC-3: 같은 내용 재사용 ----


def test_same_content_csv_pair_reuses_rows_and_switches_current_files(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    first = ready_batch(client, root, DAY28, "xlsx")
    applied(apply(client, root, first["batch_id"]))
    old_ids = _upload_ids(first)
    rows_before = _row_ids(db_session, DAY28_START)
    at_start.advance(hours=1)
    csv_latest = created(upload_file(client, root, LATEST_CSV))
    at_start.advance(minutes=1)
    second = created(upload_file(client, root, HOURLY_CSV, batch_id=csv_latest["batch_id"]))
    new_ids = _upload_ids(second)
    assert [second["files"][kind]["same_as_active"] for kind in TYPES] == [True, True]
    at_start.advance(minutes=1)
    applied_at = at_start.now

    body = applied(apply(client, root, second["batch_id"]))

    assert body["outcome"] == "already_applied"
    assert body["files"] == [
        {"result_type": "bin_latest", "reused": True},
        {"result_type": "bin_hourly", "reused": True},
    ]
    assert body["batch"]["status"] == "applied"
    # 집계 행은 그대로(행 수·행 ID·행을 만든 업로드)
    assert _row_ids(db_session, DAY28_START) == rows_before
    assert result_row_count(db_session, ResultBinLatest, DAY28_START) == 120
    assert result_row_count(db_session, ResultBinHourly, DAY28_START) == 344
    assert str(_latest_row(db_session, DAY28_START, "B001").upload_id) == old_ids["bin_latest"]
    # 현재 파일 정보만 새 업로드로
    record = active_record(db_session, DAY28_START)
    assert record is not None
    assert str(record.batch_id) == second["batch_id"]
    assert (str(record.bin_latest_upload_id), str(record.bin_hourly_upload_id)) == (
        new_ids["bin_latest"],
        new_ids["bin_hourly"],
    )
    [period] = _active_files(client, root)
    assert [file["file_name"] for file in period["files"]] == ["bin_latest.csv", "bin_hourly.csv"]
    assert [file["uploaded_at"] for file in period["files"]] == [
        _kst(START + timedelta(hours=1)),
        _kst(START + timedelta(hours=1, minutes=1)),
    ]
    assert period["uploaded_at"] == _kst(START + timedelta(hours=1, minutes=1))
    assert period["applied_at"] == _kst(applied_at)
    # 이전 XLSX 두 업로드: SUPERSEDED, 내용 삭제, 기록은 남김
    for kind, path in (("bin_latest", LATEST_XLSX), ("bin_hourly", HOURLY_XLSX)):
        old = upload_record(db_session, old_ids[kind])
        assert (old.status, old.content_deleted_at) == ("SUPERSEDED", applied_at)
        assert upload_content(db_session, old_ids[kind]) is None
        assert (old.file_name, old.row_count) == (path.name, 120 if kind == "bin_latest" else 344)
        assert upload_record(db_session, new_ids[kind]).status == "APPLIED"
        assert upload_content(db_session, new_ids[kind]) is not None
    assert history_actions(db_session, first["batch_id"]) == [
        "CREATE",
        "ADD_FILE",
        "ADD_FILE",
        "APPLY",
        "DELETE_CONTENT",
        "DELETE_CONTENT",
    ]
    assert history_actions(db_session, second["batch_id"]) == [
        "CREATE",
        "ADD_FILE",
        "ADD_FILE",
        "APPLY",
        "REUSE",
        "REUSE",
    ]


def test_history_records_apply_reuse_and_content_deletion_with_actor(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    first = ready_batch(client, root, DAY28, "xlsx")
    applied(apply(client, root, first["batch_id"]))
    at_start.advance(hours=1)
    second = ready_batch(client, root, DAY28, "csv")
    applied(apply(client, root, second["batch_id"]))
    member_id = batch_record(db_session, first["batch_id"]).owner_member_id

    apply_entry, reuse_latest, reuse_hourly = _history(db_session, second["batch_id"])[3:]
    assert (apply_entry.action, apply_entry.actor_member_id) == ("APPLY", member_id)
    assert apply_entry.detail is not None
    assert "outcome=already_applied" in apply_entry.detail
    for upload_id in _upload_ids(first).values():
        assert upload_id in apply_entry.detail  # 밀려난 업로드
    assert [(entry.action, str(entry.upload_id)) for entry in (reuse_latest, reuse_hourly)] == [
        ("REUSE", second["files"]["bin_latest"]["upload_id"]),
        ("REUSE", second["files"]["bin_hourly"]["upload_id"]),
    ]
    deletions = _history(db_session, first["batch_id"])[-2:]
    assert {str(entry.upload_id) for entry in deletions} == set(_upload_ids(first).values())
    assert {(entry.action, entry.actor_member_id) for entry in deletions} == {
        ("DELETE_CONTENT", member_id)
    }
    first_apply = _history(db_session, first["batch_id"])[3]
    assert first_apply.detail is not None
    assert "bin_latest:rows=120" in first_apply.detail
    assert "bin_hourly:rows=344" in first_apply.detail


# ---- AC-4: 다른 내용 ----


def _changed_latest_batch(
    client: TestClient, tokens: Tokens, fill_pct: str = "60.5"
) -> dict[str, Any]:
    """B001 fill_pct만 바꾼 bin_latest와 원래 bin_hourly(CSV)로 만든 준비된 묶음."""
    first = created(
        upload(client, tokens, latest_csv_with_fill(fill_pct), "bin_latest.csv", "bin_latest")
    )
    return created(upload_file(client, tokens, HOURLY_CSV, batch_id=first["batch_id"]))


def test_changed_latest_replaces_only_latest_rows_of_that_period(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    applied(apply(client, root, ready_batch(client, root, DAY29, "csv")["batch_id"]))
    day29_ids = _row_ids(db_session, DAY29_START)
    first = ready_batch(client, root, DAY28, "xlsx")
    applied(apply(client, root, first["batch_id"]))
    latest_before, hourly_before = _row_ids(db_session, DAY28_START)
    at_start.advance(hours=1)
    batch = _changed_latest_batch(client, root)
    new_ids = _upload_ids(batch)
    assert [batch["files"][kind]["same_as_active"] for kind in TYPES] == [False, True]

    body = applied(apply(client, root, batch["batch_id"]))

    assert body["outcome"] == "applied"
    assert body["files"] == [
        {"result_type": "bin_latest", "reused": False},
        {"result_type": "bin_hourly", "reused": True},
    ]
    latest_after, hourly_after = _row_ids(db_session, DAY28_START)
    assert len(latest_after) == 120
    assert latest_after.isdisjoint(latest_before)  # 지우고 새로 저장
    assert hourly_after == hourly_before  # 같은 내용이라 행 ID 그대로
    b001 = _latest_row(db_session, DAY28_START, "B001")
    assert (b001.fill_pct, b001.is_over_threshold) == (Decimal("60.5"), 0)
    assert str(b001.upload_id) == new_ids["bin_latest"]
    b002 = _latest_row(db_session, DAY28_START, "B002")
    rows = read_csv(LATEST_CSV)
    original_b002 = next(row for row in rows if row[rows[0].index("bin_id")] == "B002")
    assert b002.fill_pct == Decimal(original_b002[rows[0].index("fill_pct")])
    assert _row_ids(db_session, DAY29_START) == day29_ids  # 다른 기간은 그대로
    record = active_record(db_session, DAY28_START)
    assert record is not None
    assert (str(record.bin_latest_upload_id), str(record.bin_hourly_upload_id)) == (
        new_ids["bin_latest"],
        new_ids["bin_hourly"],
    )
    for old_id in _upload_ids(first).values():
        assert upload_record(db_session, old_id).status == "SUPERSEDED"
        assert upload_content(db_session, old_id) is None


def test_failure_while_saving_rolls_back_and_batch_can_be_applied_again(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    at_start: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = ready_batch(client, root, DAY28, "xlsx")
    applied(apply(client, root, first["batch_id"]))
    record = active_record(db_session, DAY28_START)
    assert record is not None
    active_before = (record.batch_id, record.bin_latest_upload_id, record.bin_hourly_upload_id)
    key_before = (record.order_uploaded_at, record.order_upload_id, record.applied_at)
    rows_before = _row_ids(db_session, DAY28_START)
    old_ids = _upload_ids(first)
    at_start.advance(hours=1)
    batch = _changed_latest_batch(client, root)
    original = results_repository.insert_result_rows
    calls: list[str] = []

    def broken(db: Session, result_type: Any, rows: Any) -> None:
        calls.append(str(result_type))
        raise RuntimeError("일괄 저장 실패 주입")

    monkeypatch.setattr(results_repository, "insert_result_rows", broken)

    response = apply(client, root, batch["batch_id"])

    assert response.status_code == 500, response.text
    assert response.json()["code"] == "INTERNAL_ERROR"
    assert calls == ["bin_latest"]
    record = active_record(db_session, DAY28_START)
    assert record is not None
    assert (record.batch_id, record.bin_latest_upload_id, record.bin_hourly_upload_id) == (
        active_before
    )
    assert (record.order_uploaded_at, record.order_upload_id, record.applied_at) == key_before
    assert _row_ids(db_session, DAY28_START) == rows_before
    assert _latest_row(db_session, DAY28_START, "B001").fill_pct == Decimal("55.17")
    for kind, path in (("bin_latest", LATEST_XLSX), ("bin_hourly", HOURLY_XLSX)):
        assert upload_record(db_session, old_ids[kind]).status == "APPLIED"
        assert upload_content(db_session, old_ids[kind]) == path.read_bytes()
    assert batch_record(db_session, batch["batch_id"]).status == "PENDING"
    for upload_id in _upload_ids(batch).values():
        assert upload_record(db_session, upload_id).status == "PENDING"
        assert upload_content(db_session, upload_id) is not None
    assert "APPLY" not in history_actions(db_session, batch["batch_id"])
    shown = call(client, root, "GET", batch_url(batch["batch_id"])).json()
    assert (shown["status"], shown["ready"]) == ("pending", True)

    monkeypatch.setattr(results_repository, "insert_result_rows", original)
    body = applied(apply(client, root, batch["batch_id"]))

    assert body["outcome"] == "applied"
    assert _latest_row(db_session, DAY28_START, "B001").fill_pct == Decimal("60.5")
    assert result_row_count(db_session, ResultBinLatest, DAY28_START) == 120


# ---- AC-5: 묶음 순서 ----


def test_later_ready_batch_wins_even_when_applied_first(
    client: TestClient, db_session: Session, root: Tokens, at_start: FakeClock
) -> None:
    a_first = created(upload_file(client, root, LATEST_XLSX))
    at_start.advance(minutes=1)
    batch_a = created(upload_file(client, root, HOURLY_XLSX, batch_id=a_first["batch_id"]))
    at_start.advance(minutes=1)
    batch_b = _changed_latest_batch(client, root)  # A보다 나중에 준비됨
    applied(apply(client, root, batch_b["batch_id"]))
    rows_after_b = _row_ids(db_session, DAY28_START)
    at_start.advance(minutes=1)

    body = applied(apply(client, root, batch_a["batch_id"]))

    assert body["outcome"] == "superseded"
    assert body["files"] == []
    assert (body["batch"]["status"], body["batch"]["ready"]) == ("superseded", False)
    assert batch_record(db_session, batch_a["batch_id"]).status == "SUPERSEDED"
    for upload_id in _upload_ids(batch_a).values():
        record = upload_record(db_session, upload_id)
        assert (record.status, record.content_deleted_at) == ("SUPERSEDED", at_start.now)
        assert upload_content(db_session, upload_id) is None
    active = active_record(db_session, DAY28_START)
    assert active is not None
    assert str(active.batch_id) == batch_b["batch_id"]
    assert _row_ids(db_session, DAY28_START) == rows_after_b
    assert _latest_row(db_session, DAY28_START, "B001").fill_pct == Decimal("60.5")
    for upload_id in _upload_ids(batch_b).values():
        assert upload_content(db_session, upload_id) is not None  # 현재 파일은 그대로
    assert history_actions(db_session, batch_a["batch_id"])[-1] == "SUPERSEDE"
    shown = call(client, root, "GET", batch_url(batch_a["batch_id"]))
    assert shown.status_code == 200  # superseded 묶음도 만료 시각 전까지 볼 수 있다
    assert shown.json()["status"] == "superseded"
    assert call(client, root, "GET", BATCHES).json() == {"batches": []}  # 대기 목록에는 없음


@pytest.mark.parametrize("a_applied_first", [True, False])
def test_same_second_batches_are_ordered_by_upload_id(
    client: TestClient, db_session: Session, root: Tokens, a_applied_first: bool
) -> None:
    # 시계를 멈춰 모든 업로드가 같은 초다. A의 bin_hourly가 마지막 업로드(가장 큰 업로드 ID)다.
    a_latest = created(upload_file(client, root, LATEST_XLSX))
    b_latest = created(
        upload(client, root, latest_csv_with_fill("60.5"), "bin_latest.csv", "bin_latest")
    )
    batch_b = created(upload_file(client, root, HOURLY_CSV, batch_id=b_latest["batch_id"]))
    batch_a = created(upload_file(client, root, HOURLY_XLSX, batch_id=a_latest["batch_id"]))
    times = {batch["files"][kind]["uploaded_at"] for batch in (batch_a, batch_b) for kind in TYPES}
    assert times == {_kst(START)}
    assert batch_a["files"]["bin_hourly"]["upload_id"] > batch_b["files"]["bin_hourly"]["upload_id"]

    if a_applied_first:
        assert applied(apply(client, root, batch_a["batch_id"]))["outcome"] == "applied"
        assert applied(apply(client, root, batch_b["batch_id"]))["outcome"] == "superseded"
    else:
        assert applied(apply(client, root, batch_b["batch_id"]))["outcome"] == "applied"
        assert applied(apply(client, root, batch_a["batch_id"]))["outcome"] == "applied"

    active = active_record(db_session, DAY28_START)
    assert active is not None
    assert str(active.batch_id) == batch_a["batch_id"]
    assert str(active.order_upload_id) == batch_a["files"]["bin_hourly"]["upload_id"]
    assert _latest_row(db_session, DAY28_START, "B001").fill_pct == Decimal("55.17")
    assert result_row_count(db_session, ResultBinLatest, DAY28_START) == 120


# ---- AC-6: 이전 파일 삭제 재시도 ----


def test_content_delete_failure_keeps_success_and_cleanup_job_retries(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    at_start: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = ready_batch(client, root, DAY28, "xlsx")
    applied(apply(client, root, first["batch_id"]))
    old_ids = _upload_ids(first)
    at_start.advance(hours=1)
    second = ready_batch(client, root, DAY28, "csv")
    pending = created(upload_file(client, root, DAY29 / "bin_latest.xlsx"))  # 대기 칸
    pending_id = pending["files"]["bin_latest"]["upload_id"]
    original = results_repository.clear_contents

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("파일 내용 삭제 실패 주입")

    monkeypatch.setattr(results_repository, "clear_contents", broken)

    body = applied(apply(client, root, second["batch_id"]))

    assert body["outcome"] == "already_applied"
    for kind, path in (("bin_latest", LATEST_XLSX), ("bin_hourly", HOURLY_XLSX)):
        old = upload_record(db_session, old_ids[kind])
        assert (old.status, old.content_deleted_at) == ("SUPERSEDED", None)
        assert upload_content(db_session, old_ids[kind]) == path.read_bytes()  # 내용이 남음
    assert "DELETE_CONTENT" not in history_actions(db_session, first["batch_id"])

    monkeypatch.setattr(results_repository, "clear_contents", original)
    later = at_start.now + timedelta(minutes=10)
    assert delete_superseded_contents(db_session, later) == 2

    for upload_id in old_ids.values():
        assert upload_content(db_session, upload_id) is None
        assert upload_record(db_session, upload_id).content_deleted_at == later
    for upload_id in _upload_ids(second).values():  # 현재(APPLIED) 파일은 지우지 않는다
        assert upload_record(db_session, upload_id).status == "APPLIED"
        assert upload_content(db_session, upload_id) is not None
    assert upload_content(db_session, pending_id) is not None  # 대기 칸도 그대로
    deletions = _history(db_session, first["batch_id"])[-2:]
    assert [(entry.action, entry.actor_member_id) for entry in deletions] == [
        ("DELETE_CONTENT", None),
        ("DELETE_CONTENT", None),
    ]

    assert delete_superseded_contents(db_session, later + timedelta(minutes=10)) == 0  # 멱등
    for upload_id in old_ids.values():
        assert upload_record(db_session, upload_id).content_deleted_at == later
    assert history_actions(db_session, first["batch_id"]).count("DELETE_CONTENT") == 2


def test_cleanup_job_uses_own_session_and_now(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    at_start: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = ready_batch(client, root, DAY28, "xlsx")
    applied(apply(client, root, first["batch_id"]))
    at_start.advance(hours=1)

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("파일 내용 삭제 실패 주입")

    monkeypatch.setattr(results_repository, "clear_contents", broken)
    applied(apply(client, root, ready_batch(client, root, DAY28, "csv")["batch_id"]))
    monkeypatch.undo()
    monkeypatch.setattr(apply_module, "get_sessionmaker", lambda: lambda: nullcontext(db_session))
    job_now = START + timedelta(hours=2)
    monkeypatch.setattr(apply_module, "now_kst", lambda: job_now)

    cleanup_contents_job()
    cleanup_contents_job()

    for upload_id in _upload_ids(first).values():
        assert upload_content(db_session, upload_id) is None
        assert upload_record(db_session, upload_id).content_deleted_at == job_now
    assert history_actions(db_session, first["batch_id"]).count("DELETE_CONTENT") == 2


def test_register_jobs_adds_content_cleanup_as_exclusive_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = BackgroundScheduler()
    register_jobs(scheduler)

    job = scheduler.get_job("result_content_cleanup")
    assert job is not None
    assert isinstance(job.trigger, IntervalTrigger)
    assert job.trigger.interval == timedelta(minutes=10)
    assert job.func.__wrapped__ is cleanup_contents_job  # exclusive_job이 감싼 함수

    calls: list[tuple[str, object]] = []
    monkeypatch.setattr(
        scheduler_module,
        "run_with_db_lock",
        lambda name, func: calls.append((name, func)) or True,
    )
    assert job.func() is True
    assert calls == [("result_content_cleanup", cleanup_contents_job)]


# ---- AC-8: 권한 ----


def _read_calls(client: TestClient, tokens: Tokens | None) -> dict[str, int]:
    body = {"period_start": "2026-11-28 00:00:00", "page": 1, "size": 10}
    return {
        "active": call(client, tokens, "GET", ACTIVE).status_code,
        "latest": call(client, tokens, "POST", LATEST_SEARCH, json=body).status_code,
        "hourly": call(client, tokens, "POST", HOURLY_SEARCH, json=body).status_code,
    }


@pytest.fixture
def mid_ready(client: TestClient, db_session: Session, root: Tokens) -> tuple[Tokens, str]:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    return mid, ready_batch(client, mid, DAY28, "xlsx")["batch_id"]


def test_revoking_apply_blocks_apply_but_not_reads(
    client: TestClient, db_session: Session, root: Tokens, mid_ready: tuple[Tokens, str]
) -> None:
    mid, batch_id = mid_ready
    assert put_action(client, root, "mid_admin", "admin_results", "apply", False).status_code == 200

    response = apply(client, mid, batch_id)

    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert batch_record(db_session, batch_id).status == "PENDING"
    assert _read_calls(client, mid) == {"active": 200, "latest": 200, "hourly": 200}


def test_revoking_read_blocks_active_and_row_searches(
    client: TestClient, root: Tokens, mid_ready: tuple[Tokens, str]
) -> None:
    mid, batch_id = mid_ready
    assert applied(apply(client, mid, batch_id))["outcome"] == "applied"
    assert put_action(client, root, "mid_admin", "admin_results", "read", False).status_code == 200

    assert _read_calls(client, mid) == {"active": 403, "latest": 403, "hourly": 403}
    assert call(client, mid, "GET", ACTIVE).json() == FORBIDDEN


def test_user_gets_403_and_anonymous_gets_401(
    client: TestClient, db_session: Session, mid_ready: tuple[Tokens, str]
) -> None:
    _, batch_id = mid_ready
    user = login_as(client, db_session, RoleCode.USER)

    assert apply(client, user, batch_id).status_code == 403
    assert _read_calls(client, user) == {"active": 403, "latest": 403, "hourly": 403}
    assert apply(client, None, batch_id).status_code == 401
    assert _read_calls(client, None) == {"active": 401, "latest": 401, "hourly": 401}


def test_admin_role_can_read_results_but_not_apply_by_default(
    client: TestClient, db_session: Session, root: Tokens, mid_ready: tuple[Tokens, str]
) -> None:
    _, batch_id = mid_ready
    admin = login_as(client, db_session, RoleCode.ADMIN)

    assert apply(client, admin, batch_id).status_code == 403
    assert _read_calls(client, admin) == {"active": 200, "latest": 200, "hourly": 200}


def test_other_admins_batch_apply_is_404(
    client: TestClient, db_session: Session, root: Tokens, mid_ready: tuple[Tokens, str]
) -> None:
    _, batch_id = mid_ready

    response = apply(client, root, batch_id)

    assert response.status_code == 404
    assert response.json() == BATCH_NOT_FOUND
    assert batch_record(db_session, batch_id).status == "PENDING"
    assert set(result_counts(db_session).values()) == {0}
