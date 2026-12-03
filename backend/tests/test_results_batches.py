"""대기 묶음: 교체·취소·본인 묶음·목록·만료·이력·주기 작업(스토리 ⑥-1 AC-7, R-7·R-8·R-11·R-12,
⑥-2 AC-9 취소 묶음 만료)."""

from contextlib import nullcontext
from datetime import datetime, timedelta

import pytest
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core import scheduler as scheduler_module
from app.jobs import register_jobs
from app.members.constants import RoleCode
from app.results import service as results_service
from app.results.router import upload_rate_limit_enabled
from app.results.service import expire_batches_job, expire_stale_batches
from tests.auth_support import FakeClock, Tokens, login
from tests.permission_support import LOGIN_IDS, call, login_as
from tests.result_support import (
    BATCHES,
    DAY28,
    DAY29,
    batch_record,
    batch_url,
    created,
    history_actions,
    load_real_master,
    upload,
    upload_content,
    upload_file,
    upload_record,
)

LATEST = DAY28 / "bin_latest.xlsx"
HOURLY = DAY28 / "bin_hourly.xlsx"
BATCH_NOT_FOUND = {"code": "BATCH_NOT_FOUND", "message": "업로드 묶음을 찾을 수 없습니다."}
START = datetime(2026, 12, 4, 9, 0, 0)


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


@pytest.fixture
def mid(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    return login_as(client, db_session, RoleCode.MIDDLE_ADMIN)


def _relogin(client: TestClient, role: RoleCode) -> Tokens:
    return login(client, LOGIN_IDS[role], admin=True)


def test_reupload_to_same_slot_replaces_previous_upload(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    first = created(upload_file(client, root, LATEST))
    batch_id = first["batch_id"]
    old_id = first["files"]["bin_latest"]["upload_id"]

    second = created(upload_file(client, root, DAY28 / "bin_latest.csv", batch_id=batch_id))

    new_view = second["files"]["bin_latest"]
    assert new_view["upload_id"] != old_id
    assert new_view["file_name"] == "bin_latest.csv"
    assert second["missing"] == ["bin_hourly"]
    old = upload_record(db_session, old_id)
    assert old.status == "REPLACED"
    assert upload_content(db_session, old_id) is None
    assert old.content_deleted_at == START
    assert (old.row_count, old.file_name) == (120, "bin_latest.xlsx")  # 기록은 남김
    assert upload_content(db_session, new_view["upload_id"]) is not None
    shown = call(client, root, "GET", batch_url(batch_id)).json()
    assert shown["files"]["bin_latest"]["upload_id"] == new_view["upload_id"]
    assert shown == second


def test_replacing_with_invalid_file_turns_ready_off(client: TestClient, root: Tokens) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    assert created(upload_file(client, root, HOURLY, batch_id=batch_id))["ready"] is True
    broken = (DAY28 / "bin_hourly.csv").read_text(encoding="utf-8").replace('"68.6"', '"x"', 1)

    response = upload(
        client, root, broken.encode(), "bin_hourly.csv", "bin_hourly", batch_id=batch_id
    )

    replaced = created(response)
    assert replaced["ready"] is False
    assert replaced["missing"] == []
    assert replaced["files"]["bin_hourly"]["valid"] is False


def test_cancel_clears_contents_and_closes_batch(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    full = created(upload_file(client, root, HOURLY, batch_id=batch_id))
    upload_ids = [full["files"][kind]["upload_id"] for kind in ("bin_latest", "bin_hourly")]

    response = call(client, root, "POST", f"{batch_url(batch_id)}/cancel")

    assert response.status_code == 200, response.text
    cancelled = response.json()
    assert cancelled["status"] == "cancelled"
    assert cancelled["ready"] is False
    assert [cancelled["files"][kind]["upload_id"] for kind in ("bin_latest", "bin_hourly")] == (
        upload_ids
    )
    for upload_id in upload_ids:
        assert upload_content(db_session, upload_id) is None
        assert upload_record(db_session, upload_id).status == "CANCELLED"
    record = batch_record(db_session, batch_id)
    assert (record.status, record.closed_at) == ("CANCELLED", START)

    again = upload_file(client, root, HOURLY, batch_id=batch_id)
    cancel_again = call(client, root, "POST", f"{batch_url(batch_id)}/cancel")
    shown = call(client, root, "GET", batch_url(batch_id))

    assert again.status_code == 404
    assert again.json() == BATCH_NOT_FOUND
    assert cancel_again.status_code == 404
    assert cancel_again.json() == BATCH_NOT_FOUND
    assert shown.status_code == 200  # 취소한 묶음은 조회할 수 있다(상태 cancelled)
    assert shown.json()["status"] == "cancelled"


def test_cancelled_batch_is_404_after_its_expiry_time(
    client: TestClient, db_session: Session, at_start: FakeClock, root: Tokens
) -> None:
    # 스토리 ⑥-2 R-8(b): 취소한 묶음도 만료 시각(생성 + 24시간)이 지나면 조회·취소에서 404다.
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    assert call(client, root, "POST", f"{batch_url(batch_id)}/cancel").status_code == 200
    at_start.advance(hours=23, minutes=59, seconds=59)
    root = _relogin(client, RoleCode.SUPER_ADMIN)
    assert call(client, root, "GET", batch_url(batch_id)).status_code == 200  # 아직 만료 전

    at_start.advance(seconds=1)
    shown = call(client, root, "GET", batch_url(batch_id))
    cancel = call(client, root, "POST", f"{batch_url(batch_id)}/cancel")

    for response in (shown, cancel):
        assert response.status_code == 404, response.text
        assert response.json() == BATCH_NOT_FOUND
    assert batch_record(db_session, batch_id).status == "CANCELLED"


def test_other_admins_batch_is_404_everywhere(
    client: TestClient, db_session: Session, root: Tokens, mid: Tokens
) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]

    put = upload_file(client, mid, HOURLY, batch_id=batch_id)
    shown = call(client, mid, "GET", batch_url(batch_id))
    cancel = call(client, mid, "POST", f"{batch_url(batch_id)}/cancel")

    for response in (put, shown, cancel):
        assert response.status_code == 404, response.text
        assert response.json() == BATCH_NOT_FOUND
    assert batch_record(db_session, batch_id).status == "PENDING"
    assert call(client, root, "GET", batch_url(batch_id)).json()["missing"] == ["bin_hourly"]


def test_unknown_or_malformed_batch_id(client: TestClient, root: Tokens) -> None:
    unknown = "01900000-0000-7000-8000-000000000000"

    put = upload_file(client, root, LATEST, batch_id=unknown)
    shown = call(client, root, "GET", batch_url(unknown))
    malformed = call(client, root, "GET", batch_url("abc"))

    assert put.status_code == 404
    assert put.json() == BATCH_NOT_FOUND
    assert shown.status_code == 404
    assert malformed.status_code == 400
    assert malformed.json()["field"] == "batch_id"


def test_list_shows_only_own_open_batches_newest_first(
    client: TestClient, at_start: FakeClock, root: Tokens, mid: Tokens
) -> None:
    expired = created(upload_file(client, root, LATEST))["batch_id"]
    at_start.advance(hours=1)
    older = created(upload_file(client, root, LATEST))["batch_id"]
    cancelled = created(upload_file(client, root, DAY29 / "bin_latest.xlsx"))["batch_id"]
    call(client, root, "POST", f"{batch_url(cancelled)}/cancel")
    at_start.advance(hours=1)
    newer = created(upload_file(client, root, DAY29 / "bin_hourly.xlsx"))["batch_id"]
    created(upload_file(client, mid, LATEST))  # 다른 관리자의 묶음
    at_start.advance(hours=22)  # 처음 묶음은 정확히 24시간: 만료
    root_again = _relogin(client, RoleCode.SUPER_ADMIN)

    response = call(client, root_again, "GET", BATCHES)

    assert response.status_code == 200, response.text
    batches = response.json()["batches"]
    assert [batch["batch_id"] for batch in batches] == [newer, older]
    assert expired not in {batch["batch_id"] for batch in batches}
    assert batches[0]["missing"] == ["bin_latest"]
    assert batches[0]["files"]["bin_hourly"]["row_count"] == 306


def test_expired_batch_is_404_before_job_and_job_expires_it_idempotently(
    client: TestClient, db_session: Session, at_start: FakeClock, root: Tokens
) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    full = created(upload_file(client, root, HOURLY, batch_id=batch_id))
    upload_ids = [full["files"][kind]["upload_id"] for kind in ("bin_latest", "bin_hourly")]
    at_start.advance(hours=1)
    keep_id = created(upload_file(client, root, DAY29 / "bin_latest.xlsx"))["batch_id"]
    at_start.advance(hours=22, minutes=59, seconds=59)
    root = _relogin(client, RoleCode.SUPER_ADMIN)
    assert call(client, root, "GET", batch_url(batch_id)).status_code == 200  # 아직 만료 전

    at_start.advance(seconds=1)  # 생성 + 24시간: 만료
    shown = call(client, root, "GET", batch_url(batch_id))
    put = upload_file(client, root, DAY28 / "bin_hourly.csv", batch_id=batch_id)
    cancel = call(client, root, "POST", f"{batch_url(batch_id)}/cancel")

    for response in (shown, put, cancel):
        assert response.status_code == 404, response.text
        assert response.json() == BATCH_NOT_FOUND
    assert batch_record(db_session, batch_id).status == "PENDING"  # 주기 작업 전

    now = at_start.now
    assert expire_stale_batches(db_session, now) == 1

    record = batch_record(db_session, batch_id)
    assert (record.status, record.closed_at) == ("EXPIRED", now)
    for upload_id in upload_ids:
        assert upload_content(db_session, upload_id) is None
        assert upload_record(db_session, upload_id).status == "EXPIRED"
        assert upload_record(db_session, upload_id).content_deleted_at == now
    assert batch_record(db_session, keep_id).status == "PENDING"  # 아직 만료 전인 묶음은 그대로
    assert history_actions(db_session, batch_id)[-1] == "EXPIRE"

    later = now + timedelta(minutes=10)
    assert expire_stale_batches(db_session, later) == 0  # 다시 실행해도 결과가 같다
    record = batch_record(db_session, batch_id)
    assert (record.status, record.closed_at) == ("EXPIRED", now)
    assert history_actions(db_session, batch_id).count("EXPIRE") == 1
    assert call(client, root, "GET", batch_url(batch_id)).status_code == 404


def test_history_records_create_add_replace_cancel(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    created(upload_file(client, root, HOURLY, batch_id=batch_id))
    created(upload_file(client, root, DAY28 / "bin_hourly.csv", batch_id=batch_id))
    call(client, root, "POST", f"{batch_url(batch_id)}/cancel")

    assert history_actions(db_session, batch_id) == [
        "CREATE",
        "ADD_FILE",
        "ADD_FILE",
        "REPLACE_FILE",
        "CANCEL",
    ]


def test_expiry_job_uses_own_session_and_now(
    client: TestClient, db_session: Session, root: Tokens, monkeypatch: pytest.MonkeyPatch
) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    monkeypatch.setattr(
        results_service, "get_sessionmaker", lambda: lambda: nullcontext(db_session)
    )
    monkeypatch.setattr(results_service, "now_kst", lambda: START + timedelta(hours=25))

    expire_batches_job()
    expire_batches_job()

    assert batch_record(db_session, batch_id).status == "EXPIRED"
    assert history_actions(db_session, batch_id).count("EXPIRE") == 1


def test_register_jobs_adds_batch_expiry_as_exclusive_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = BackgroundScheduler()
    register_jobs(scheduler)

    job = scheduler.get_job("result_batch_expiry")
    assert job is not None
    assert isinstance(job.trigger, IntervalTrigger)
    assert job.trigger.interval == timedelta(minutes=10)
    assert job.func.__wrapped__ is expire_batches_job  # exclusive_job이 감싼 함수

    calls: list[tuple[str, object]] = []
    monkeypatch.setattr(
        scheduler_module,
        "run_with_db_lock",
        lambda name, func: calls.append((name, func)) or True,
    )
    assert job.func() is True
    assert calls == [("result_batch_expiry", expire_batches_job)]
