"""같은 기간 결과 묶음의 동시 반영(스토리 ⑥-2 AC-5 뒷부분, R-3, 명세 6절 E6).

실제 DB 연결 두 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). 서로 다른 관리자 FIRST·SECOND가
같은 기간(11/28)의 묶음을 하나씩 준비한다. SECOND의 묶음을 나중에 준비하므로 순서 키가 더 크다.
두 묶음은 B001의 fill_pct만 달라(61.5·62.5) 어느 묶음의 행이 남았는지 알 수 있다.

1. 그 기간의 첫 반영 두 개를 동시에 시작한다. 현재 결과 행이 없어 둘 다 간격 잠금을 잡고, 행을
   넣을 때 한쪽이 교착(1213)으로 롤백된 뒤 다시 시도해 먼저 커밋한 결과를 본다.
2. 현재 결과가 이미 있을 때: 먼저 온 요청이 기간 행을 잠근 채 멈추고, 다른 요청이 같은 행의 잠금
   읽기(SELECT … FOR UPDATE)에서 기다리는 것을 확인한 뒤 계속한다(순서 키가 큰 쪽이 먼저 오는 경우와
   나중에 오는 경우 모두).

어느 경우든 500이 없고, 최종 현재 결과는 순서 키가 큰 묶음(SECOND)이며, 그 기간의 행 수는 파일 행
수(120·344)와 같다(중복 없음).
"""

import threading
from collections.abc import Iterator
from datetime import datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from app.core.db import get_sessionmaker
from app.factory import create_app
from app.members.constants import RoleCode
from app.raw_data.models import (
    RawBin,
    RawBinCollection,
    RawBinMeasurement,
    RawLoadFile,
    RawLoadIssue,
)
from app.results import repository as results_repository
from app.results.models import (
    ResultActivePeriod,
    ResultBatch,
    ResultBatchHistory,
    ResultBinHourly,
    ResultBinLatest,
    ResultUpload,
    ResultUploadError,
)
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import Tokens, login, make_member
from tests.concurrency_support import (
    delete_committed_members,
    in_thread,
    wait_for_blocked_locking_read,
)
from tests.permission_support import seed_all
from tests.result_support import (
    DAY28,
    DAY28_START,
    active_record,
    applied,
    apply,
    created,
    latest_csv_with_fill,
    load_real_master,
    result_row_count,
    upload,
    upload_file,
)

FIRST, SECOND = "applyrace01", "applyrace02"


def _clear_committed_results(engine: Engine) -> None:
    """커밋된 결과·원본 데이터를 모두 지운다(외래 키 의존 역순)."""
    with engine.begin() as connection:
        for model in (
            ResultBinLatest,
            ResultBinHourly,
            ResultActivePeriod,
            ResultBatchHistory,
            ResultUploadError,
            ResultUpload,
            ResultBatch,
            RawLoadIssue,
            RawBinMeasurement,
            RawBinCollection,
            RawBin,
            RawLoadFile,
        ):
            connection.execute(delete(model))


@pytest.fixture
def two_admins(engine: Engine) -> Iterator[None]:
    _clear_committed_results(engine)
    delete_committed_members(engine, [FIRST, SECOND])
    with get_sessionmaker()() as db:
        seed_all(db)
        load_real_master(db)
        make_member(db, FIRST, role=RoleCode.SUPER_ADMIN)
        make_member(db, SECOND, role=RoleCode.MIDDLE_ADMIN)
    yield
    _clear_committed_results(engine)
    delete_committed_members(engine, [FIRST, SECOND])


@pytest.fixture
def real_app() -> FastAPI:
    # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.
    application = create_app()
    application.dependency_overrides[upload_rate_limit_enabled] = lambda: False
    return application


def _tokens(app: FastAPI) -> dict[str, Tokens]:
    return {login_id: login(TestClient(app), login_id, admin=True) for login_id in (FIRST, SECOND)}


def _ready(app: FastAPI, tokens: Tokens, fill_pct: str) -> str:
    """B001 fill_pct를 바꾼 bin_latest와 원래 bin_hourly로 준비된 묶음을 만든다."""
    client = TestClient(app)
    first = created(
        upload(client, tokens, latest_csv_with_fill(fill_pct), "bin_latest.csv", "bin_latest")
    )
    batch = created(
        upload_file(client, tokens, DAY28 / "bin_hourly.xlsx", batch_id=first["batch_id"])
    )
    assert batch["ready"] is True
    return str(batch["batch_id"])


def _responses(results: list[dict[str, object]]) -> list[httpx.Response]:
    responses: list[httpx.Response] = []
    for result in results:
        response = result.get("response")
        assert isinstance(response, httpx.Response), result  # 스레드 안 예외 없음
        responses.append(response)
    return responses


def _assert_final(winner: str) -> None:
    with get_sessionmaker()() as db:
        active = active_record(db, DAY28_START)
        assert active is not None
        assert str(active.batch_id) == winner
        assert result_row_count(db, ResultBinLatest, DAY28_START) == 120
        assert result_row_count(db, ResultBinHourly, DAY28_START) == 344
        assert _distinct_bins(db, DAY28_START) == 120
        assert _b001_fill(db) == Decimal("62.5")
        assert db.scalar(select(func.count()).select_from(ResultActivePeriod)) == 1


def _distinct_bins(db: Session, period_start: datetime) -> int:
    query = select(func.count(func.distinct(ResultBinLatest.bin_id))).where(
        ResultBinLatest.period_start == period_start
    )
    return int(db.scalar(query) or 0)


def _b001_fill(db: Session) -> Any:
    return db.scalar(
        select(ResultBinLatest.fill_pct).where(
            ResultBinLatest.period_start == DAY28_START, ResultBinLatest.bin_id == "B001"
        )
    )


def test_concurrent_first_applies_keep_newest_batch_without_duplicates(
    two_admins: None, real_app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    tokens = _tokens(real_app)
    older = _ready(real_app, tokens[FIRST], "61.5")
    newer = _ready(real_app, tokens[SECOND], "62.5")
    # 두 요청이 모두 (없는) 기간 행의 간격 잠금을 잡을 때까지 서로 기다리게 해 실제로 겹치게 한다.
    original = results_repository.lock_active_period
    both_locked = threading.Barrier(2)
    found: list[bool] = []

    def lock_together(db: Session, period_start: datetime) -> Any:
        active = original(db, period_start)
        found.append(active is not None)
        if active is None and len(found) <= 2:
            both_locked.wait(timeout=30)
        return active

    monkeypatch.setattr(results_repository, "lock_active_period", lock_together)

    def run(login_id: str, batch_id: str) -> httpx.Response:
        return apply(TestClient(real_app), tokens[login_id], batch_id)

    first, first_result = in_thread(lambda: run(FIRST, older))
    second, second_result = in_thread(lambda: run(SECOND, newer))
    first.start()
    second.start()
    first.join(timeout=120)
    second.join(timeout=120)

    older_response, newer_response = _responses([first_result, second_result])
    assert older_response.status_code == 200, older_response.text
    assert newer_response.status_code == 200, newer_response.text
    # 둘 다 빈 기간을 보고 시작했고, 현재 결과 행을 넣다 교착한 한쪽이 다시 시도해 먼저 커밋한
    # 결과를 보았다(세 번째 잠금 읽기).
    assert found == [False, False, True]
    assert newer_response.json()["outcome"] == "applied"
    # 먼저 커밋한 쪽에 따라: 오래된 묶음이 먼저면 applied 뒤 밀려나고, 나중이면 superseded
    assert older_response.json()["outcome"] in {"applied", "superseded"}
    _assert_final(newer)


@pytest.mark.parametrize("newer_first", [False, True])
def test_apply_waits_for_period_lock_and_newest_batch_wins(
    engine: Engine,
    two_admins: None,
    real_app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    newer_first: bool,
) -> None:
    tokens = _tokens(real_app)
    base = _ready(real_app, tokens[FIRST], "60.5")
    assert applied(apply(TestClient(real_app), tokens[FIRST], base))["outcome"] == "applied"
    older = _ready(real_app, tokens[FIRST], "61.5")
    newer = _ready(real_app, tokens[SECOND], "62.5")
    order = [(SECOND, newer), (FIRST, older)] if newer_first else [(FIRST, older), (SECOND, newer)]

    original = results_repository.lock_active_period
    paused = threading.Event()
    saw_waiter: list[bool] = []

    def pause_first(db: Session, period_start: datetime) -> Any:
        active = original(db, period_start)
        if not paused.is_set():
            paused.set()
            # 먼저 온 요청: 기간 행을 잠근 상태. 다른 요청이 같은 잠금을 기다릴 때까지 멈춘다.
            saw_waiter.append(wait_for_blocked_locking_read(engine))
        return active

    monkeypatch.setattr(results_repository, "lock_active_period", pause_first)

    def run(login_id: str, batch_id: str) -> httpx.Response:
        return apply(TestClient(real_app), tokens[login_id], batch_id)

    (first_id, first_batch), (second_id, second_batch) = order
    first, first_result = in_thread(lambda: run(first_id, first_batch))
    first.start()
    assert paused.wait(timeout=30)
    second, second_result = in_thread(lambda: run(second_id, second_batch))
    second.start()
    first.join(timeout=120)
    second.join(timeout=120)

    responses = _responses([first_result, second_result])
    assert saw_waiter == [True]  # 두 번째 요청이 실제로 기간 행 잠금을 기다렸다
    assert [response.status_code for response in responses] == [200, 200], [
        response.text for response in responses
    ]
    outcomes = [response.json()["outcome"] for response in responses]
    assert outcomes == (["applied", "superseded"] if newer_first else ["applied", "applied"])
    _assert_final(newer)
