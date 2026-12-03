"""기준 기간 읽기와 묶음 기간 대조(스토리 ⑥-1 AC-4·⑥-2 AC-9, 명세 7.3절 '업로드 한 건에 기준 기간
하나').

기간 오류는 400 `INVALID_PERIOD`와 처음 문제 행의 `row`(헤더를 1행으로 센 행 번호)·`field`이고
아무것도 저장하지 않는다.
"""

from datetime import datetime
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.errors import BadRequestError
from app.members.constants import RoleCode
from app.results.models import ResultBatch
from app.results.router import upload_rate_limit_enabled
from app.results.service import _ensure_same_period
from app.results.validation import Period
from tests.auth_support import Tokens
from tests.permission_support import call, login_as
from tests.result_support import (
    DAY28,
    DAY29,
    batch_url,
    created,
    csv_bytes,
    load_real_master,
    read_csv,
    read_xlsx,
    set_cell,
    table_counts,
    upload,
    upload_file,
    upload_record,
    xlsx_bytes,
)

LATEST_CSV = DAY28 / "bin_latest.csv"


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _set_all(rows: list[list[str]], name: str, value: str) -> None:
    for line in range(2, len(rows) + 1):
        set_cell(rows, line, name, value)


def _period_error(
    client: TestClient, db: Session, tokens: Tokens, rows: list[list[Any]], *, xlsx: bool = False
) -> dict[str, Any]:
    before = table_counts(db)
    content = xlsx_bytes(rows) if xlsx else csv_bytes(rows)
    response = upload(
        client, tokens, content, "latest.xlsx" if xlsx else "latest.csv", "bin_latest"
    )
    assert response.status_code == 400, response.text
    body = response.json()
    assert body["code"] == "INVALID_PERIOD"
    assert table_counts(db) == before
    return body


def test_blank_period_start_on_row_5(client: TestClient, db_session: Session, root: Tokens) -> None:
    rows = read_csv(LATEST_CSV)
    set_cell(rows, 5, "period_start", "")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (5, "period_start")


def test_only_row_7_has_another_period(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    rows = read_csv(LATEST_CSV)
    set_cell(rows, 7, "period_start", "2026-11-29 00:00:00")
    set_cell(rows, 7, "period_end", "2026-11-29 12:00:00")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (7, "period_start")


def test_only_period_end_differs_on_a_row(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    rows = read_csv(LATEST_CSV)
    set_cell(rows, 30, "period_end", "2026-11-28 13:00:00")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (30, "period_end")


@pytest.mark.parametrize(
    "value",
    [
        "2026-11-28T00:00:00",
        "2026-11-28",
        "2026-11-28 00:00:00.000",
        "2026-11-28 00:00:00+09:00",
        "2026-02-30 00:00:00",
        "2026/11/28 00:00:00",
    ],
)
def test_malformed_period_value(
    client: TestClient, db_session: Session, root: Tokens, value: str
) -> None:
    rows = read_csv(LATEST_CSV)
    set_cell(rows, 2, "period_start", value)

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (2, "period_start")


def test_six_hour_period_is_rejected_on_period_end(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    rows = read_csv(LATEST_CSV)
    _set_all(rows, "period_end", "2026-11-28 06:00:00")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (2, "period_end")
    assert "12시간" in body["message"]


def test_period_not_starting_on_the_hour_is_rejected_on_period_start(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    rows = read_csv(LATEST_CSV)
    _set_all(rows, "period_start", "2026-11-28 00:30:00")
    _set_all(rows, "period_end", "2026-11-28 12:30:00")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (2, "period_start")
    assert "정시" in body["message"]


def test_first_row_off_the_hour_is_reported_on_row_2_even_if_other_rows_differ(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    # 스토리 ⑥-2 R-8(a): 첫 데이터 행의 기간 자체를 다른 행과 비교하기 전에 검사한다.
    rows = read_csv(LATEST_CSV)
    set_cell(rows, 2, "period_start", "2026-11-28 00:30:00")
    set_cell(rows, 2, "period_end", "2026-11-28 12:30:00")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (2, "period_start")
    assert "정시" in body["message"]


def test_first_row_wrong_length_is_reported_on_row_2_period_end(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    rows = read_csv(LATEST_CSV)
    set_cell(rows, 2, "period_end", "2026-11-28 06:00:00")

    body = _period_error(client, db_session, root, rows)

    assert (body["row"], body["field"]) == (2, "period_end")
    assert "12시간" in body["message"]


def test_xlsx_numeric_period_cell_is_invalid_period(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    rows = read_xlsx(DAY28 / "bin_latest.xlsx")
    set_cell(rows, 3, "period_end", 46354.5)  # 날짜 서식이 없는 숫자 셀

    body = _period_error(client, db_session, root, rows, xlsx=True)

    assert (body["row"], body["field"]) == (3, "period_end")


def test_other_period_file_into_batch_is_period_mismatch(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    batch = created(upload_file(client, root, DAY28 / "bin_latest.xlsx"))
    before = table_counts(db_session)

    response = upload_file(client, root, DAY29 / "bin_hourly.xlsx", batch_id=batch["batch_id"])

    assert response.status_code == 400, response.text
    body = response.json()
    assert (body["code"], body["row"], body["field"]) == ("PERIOD_MISMATCH", 2, "period_start")
    assert "2026-11-29 00:00:00" in body["message"]
    assert "2026-11-28 00:00:00" in body["message"]
    assert table_counts(db_session) == before
    view = call(client, root, "GET", batch_url(batch["batch_id"])).json()
    assert view["ready"] is False
    assert view["missing"] == ["bin_hourly"]
    assert view["files"]["bin_latest"] == batch["files"]["bin_latest"]
    kept = upload_record(db_session, batch["files"]["bin_latest"]["upload_id"])
    assert kept.status == "PENDING"
    assert kept.content == (DAY28 / "bin_latest.xlsx").read_bytes()


def test_period_mismatch_reports_period_end_when_only_the_end_differs() -> None:
    # 12시간 규칙 때문에 API로는 만들 수 없는 경우(시작만 같고 종료가 다름)를 직접 확인한다.
    batch = ResultBatch(
        period_start=datetime(2026, 11, 28, 0, 0, 0), period_end=datetime(2026, 11, 28, 12, 0, 0)
    )
    period = Period(datetime(2026, 11, 28, 0, 0, 0), datetime(2026, 11, 28, 13, 0, 0), row=2)

    with pytest.raises(BadRequestError) as caught:
        _ensure_same_period(batch, period)

    assert (caught.value.code, caught.value.field, caught.value.row) == (
        "PERIOD_MISMATCH",
        "period_end",
        2,
    )
