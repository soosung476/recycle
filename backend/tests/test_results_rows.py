"""결과 행 검사(스토리 ⑥-1 AC-5, 명세 2절 자료형·결과 키, 3절, 8절 '결과 검증').

정상 파일 복사본의 한 칸만 바꿔 올리면 업로드는 저장되고(201, `valid: false`) 해당 행·열 오류만
나온다.
"""

from collections.abc import Callable
from datetime import datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import Tokens
from tests.permission_support import login_as
from tests.result_support import (
    DAY28,
    created,
    csv_bytes,
    load_real_master,
    read_csv,
    read_xlsx,
    set_cell,
    upload,
    upload_file,
    upload_record,
    xlsx_bytes,
)

LATEST_CSV = DAY28 / "bin_latest.csv"
HOURLY_CSV = DAY28 / "bin_hourly.csv"
LATEST_XLSX = DAY28 / "bin_latest.xlsx"
HOURLY_XLSX = DAY28 / "bin_hourly.xlsx"
TIME_COLUMNS = {
    "bin_latest": ("period_start", "period_end", "measured_at", "last_collected_at"),
    "bin_hourly": ("period_start", "period_end", "hour_start"),
}


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


Edit = Callable[[list[list[Any]]], None]


def _cell(line: int, name: str, value: Any) -> Edit:
    return lambda rows: set_cell(rows, line, name, value)


def _cells(*edits: Edit) -> Edit:
    def apply(rows: list[list[Any]]) -> None:
        for edit in edits:
            edit(rows)

    return apply


def _append_copy(line: int) -> Edit:
    return lambda rows: rows.append(list(rows[line - 1]))


def _upload_edited(
    client: TestClient, tokens: Tokens, result_type: str, edit: Edit, *, xlsx: bool
) -> dict[str, Any]:
    source = DAY28 / f"{result_type}.{'xlsx' if xlsx else 'csv'}"
    rows = read_xlsx(source) if xlsx else read_csv(source)
    edit(rows)
    content = xlsx_bytes(rows) if xlsx else csv_bytes(rows)
    response = upload(client, tokens, content, source.name, result_type)
    return created(response)["files"][result_type]


LATEST_CASES = [
    # (편집, 기대 오류 [(행, 열)], XLSX로 올림)
    pytest.param(_cell(3, "bin_id", 2), [(3, "bin_id")], True, id="xlsx-numeric-bin_id"),
    pytest.param(_cell(4, "zone_id", 1), [(4, "zone_id")], True, id="xlsx-numeric-zone_id"),
    pytest.param(_cell(3, "bin_id", "B999"), [(3, "bin_id")], False, id="unknown-bin"),
    pytest.param(_cell(3, "bin_id", "b002"), [(3, "bin_id")], False, id="bin-id-case"),
    pytest.param(_cell(2, "zone_id", "PZ002"), [(2, "zone_id")], False, id="other-zone"),
    pytest.param(_append_copy(2), [(122, "bin_id")], False, id="duplicate-key"),
    pytest.param(_cell(2, "fill_pct", "101"), [(2, "fill_pct")], False, id="fill-101"),
    pytest.param(_cell(2, "fill_pct", "abc"), [(2, "fill_pct")], False, id="fill-abc"),
    pytest.param(_cell(2, "fill_pct", "1,000"), [(2, "fill_pct")], False, id="fill-comma"),
    pytest.param(_cell(2, "fill_pct", "55%"), [(2, "fill_pct")], False, id="fill-unit"),
    pytest.param(_cell(2, "fill_pct", "5.5e1"), [(2, "fill_pct")], False, id="fill-exponent"),
    pytest.param(_cell(2, "fill_pct", "55.12345"), [(2, "fill_pct")], False, id="fill-5-places"),
    pytest.param(_cell(2, "fill_pct", True), [(2, "fill_pct")], True, id="xlsx-boolean-fill"),
    pytest.param(
        _cell(2, "threshold_pct", ""), [(2, "threshold_pct")], False, id="threshold-blank"
    ),
    pytest.param(_cell(2, "bin_type", " "), [(2, "bin_type")], False, id="bin-type-blank"),
    pytest.param(_cell(2, "bin_name", ""), [(2, "bin_name")], False, id="bin-name-blank"),
    pytest.param(
        _cell(2, "is_over_threshold", "2"), [(2, "is_over_threshold")], False, id="over-2"
    ),
    pytest.param(
        _cells(_cell(2, "fill_pct", "90"), _cell(2, "threshold_pct", "80")),
        [(2, "is_over_threshold")],
        False,
        id="over-0-but-above",
    ),
    pytest.param(
        _cells(_cell(2, "fill_pct", "80"), _cell(2, "is_over_threshold", "1")),
        [(2, "is_over_threshold")],
        False,
        id="over-1-but-equal",
    ),
    pytest.param(_cell(2, "fill_pct", ""), [(2, "fill_pct")], False, id="only-fill-blank"),
    pytest.param(
        _cells(_cell(2, "fill_pct", ""), _cell(2, "measured_at", "")),
        [(2, "measured_at"), (2, "fill_pct")],  # 한 행 안에서는 헤더 열 순서
        False,
        id="only-over-present",
    ),
    pytest.param(
        _cell(2, "measured_at", "2026-11-28 12:00:00"),
        [(2, "measured_at")],
        False,
        id="measured-at-period-end",
    ),
    pytest.param(
        _cell(2, "measured_at", "2026-11-28T10:00:00"),
        [(2, "measured_at")],
        False,
        id="measured-t-format",
    ),
    pytest.param(
        _cell(2, "last_collected_at", "2026-11-28 12:00:01"),
        # 종료 뒤 수거 시각이면 측정 시각도 그보다 이르다(열마다 각각 셈)
        [(2, "measured_at"), (2, "last_collected_at")],
        False,
        id="collected-after-period-end",
    ),
    pytest.param(
        _cell(5, "last_collected_at", "2026-11-28 10:00:00"),
        [(5, "measured_at")],
        False,
        id="measured-before-collected",
    ),
    pytest.param(
        _cells(_cell(2, "zone_id", ""), _cell(2, "fill_pct", "abc"), _cell(2, "bin_type", "")),
        [(2, "zone_id"), (2, "bin_type"), (2, "fill_pct")],
        False,
        id="several-columns-each-counted",
    ),
]


@pytest.mark.parametrize(("edit", "expected", "xlsx"), LATEST_CASES)
def test_latest_row_errors(
    client: TestClient,
    root: Tokens,
    edit: Edit,
    expected: list[tuple[int, str]],
    xlsx: bool,
) -> None:
    view = _upload_edited(client, root, "bin_latest", edit, xlsx=xlsx)

    assert view["valid"] is False
    assert view["error_count"] == len(expected)
    assert [(error["row"], error["field"]) for error in view["errors"]] == expected


HOURLY_CASES = [
    pytest.param(
        _cell(2, "hour_start", "2026-11-28 01:30:00"), [(2, "hour_start")], False, id="half-hour"
    ),
    pytest.param(
        _cell(2, "hour_start", "2026-11-28 12:00:00"), [(2, "hour_start")], False, id="at-end"
    ),
    pytest.param(
        _cell(2, "hour_start", "2026-11-27 23:00:00"), [(2, "hour_start")], False, id="before"
    ),
    pytest.param(_cell(2, "hour_start", ""), [(2, "hour_start")], False, id="blank-hour"),
    pytest.param(
        _cell(2, "measurement_count", "3.5"), [(2, "measurement_count")], False, id="count-3.5"
    ),
    pytest.param(
        _cell(2, "measurement_count", 3.5), [(2, "measurement_count")], True, id="xlsx-count-3.5"
    ),
    pytest.param(
        _cell(2, "measurement_count", "-1"), [(2, "measurement_count")], False, id="count-negative"
    ),
    pytest.param(_cell(2, "over_count", "2"), [(2, "over_count")], False, id="over-above-count"),
    pytest.param(_cell(2, "avg_fill_pct", ""), [(2, "avg_fill_pct")], False, id="avg-blank"),
    pytest.param(_cell(2, "avg_fill_pct", "100.5"), [(2, "avg_fill_pct")], False, id="avg-range"),
    pytest.param(_append_copy(2), [(346, "hour_start")], False, id="duplicate-key"),
    pytest.param(_cell(2, "bin_id", 4), [(2, "bin_id")], True, id="xlsx-numeric-bin_id"),
]


@pytest.mark.parametrize(("edit", "expected", "xlsx"), HOURLY_CASES)
def test_hourly_row_errors(
    client: TestClient,
    root: Tokens,
    edit: Edit,
    expected: list[tuple[int, str]],
    xlsx: bool,
) -> None:
    view = _upload_edited(client, root, "bin_hourly", edit, xlsx=xlsx)

    assert view["valid"] is False
    assert view["error_count"] == len(expected)
    assert [(error["row"], error["field"]) for error in view["errors"]] == expected


def test_numeric_id_cell_reason_asks_to_reimport_csv_as_text(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    view = _upload_edited(client, root, "bin_latest", _cell(3, "bin_id", 2), xlsx=True)

    [error] = view["errors"]
    assert "CSV를 텍스트로 다시 가져오세요" in error["reason"]
    record = upload_record(db_session, view["upload_id"])
    assert record.is_valid is False
    assert record.normalized_sha256 is None  # 지문은 유효한 업로드에만
    assert record.content is not None  # 오류가 있어도 파일을 저장해 미리보기·오류 CSV를 준다
    assert view["preview_rows"][1]["bin_id"] == "2"


def test_whole_number_float_count_from_xlsx_is_accepted(client: TestClient, root: Tokens) -> None:
    def edit(rows: list[list[Any]]) -> None:
        set_cell(rows, 2, "measurement_count", 3.0)
        set_cell(rows, 2, "over_count", 1.0)

    view = _upload_edited(client, root, "bin_hourly", edit, xlsx=True)

    assert view["valid"] is True
    assert view["preview_rows"][0]["measurement_count"] == "3"
    assert view["preview_rows"][0]["over_count"] == "1"


def test_values_are_trimmed_and_numbers_normalized(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    original = created(upload_file(client, root, LATEST_CSV))["files"]["bin_latest"]

    def edit(rows: list[list[Any]]) -> None:
        set_cell(rows, 2, "bin_id", "  B001 ")
        set_cell(rows, 2, "threshold_pct", "80.00")
        set_cell(rows, 2, "fill_pct", "55.1700")
        set_cell(rows, 2, "measured_at", " 2026-09-24 22:00:00 ")
        set_cell(rows, 2, "last_collected_at", "   ")

    view = _upload_edited(client, root, "bin_latest", edit, xlsx=False)

    assert view["valid"] is True
    first = view["preview_rows"][0]
    assert (first["bin_id"], first["threshold_pct"], first["fill_pct"]) == ("B001", "80", "55.17")
    assert first["last_collected_at"] is None
    same = upload_record(db_session, view["upload_id"]).normalized_sha256
    assert same == upload_record(db_session, original["upload_id"]).normalized_sha256


def _as_datetime_cells(rows: list[list[Any]], columns: tuple[str, ...]) -> list[list[Any]]:
    """시각 문자열을 XLSX 날짜·시간 셀로 바꾼다(초 단위 반올림을 확인하도록 1초 앞 0.6초를 섞음)."""
    header = rows[0]
    converted = [list(header)]
    for index, row in enumerate(rows[1:]):
        new_row = list(row)
        for name in columns:
            value = row[header.index(name)]
            if isinstance(value, str):
                parsed = datetime.strptime(value, "%Y-%m-%d %H:%M:%S")
                if index % 2:
                    parsed -= timedelta(microseconds=400_000)  # 0.6초 -> 다음 초로 반올림
                new_row[header.index(name)] = parsed
        converted.append(new_row)
    return converted


@pytest.mark.parametrize("result_type", ["bin_latest", "bin_hourly"])
def test_xlsx_datetime_cells_normalize_like_text_cells(
    client: TestClient, db_session: Session, root: Tokens, result_type: str
) -> None:
    source = DAY28 / f"{result_type}.xlsx"
    text_view = created(upload_file(client, root, source))["files"][result_type]
    rows = _as_datetime_cells(read_xlsx(source), TIME_COLUMNS[result_type])
    assert isinstance(rows[2][rows[0].index("period_start")], datetime)

    response = upload(client, root, xlsx_bytes(rows), source.name, result_type)

    view = created(response)["files"][result_type]
    assert view["valid"] is True, view["errors"]
    assert view["error_count"] == 0
    assert view["preview_rows"] == text_view["preview_rows"]
    assert created(response)["period_start"] == "2026-11-28 00:00:00"
    text_sha = upload_record(db_session, text_view["upload_id"]).normalized_sha256
    assert upload_record(db_session, view["upload_id"]).normalized_sha256 == text_sha


def test_errors_show_first_100_in_file_order_and_count_all(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    def edit(rows: list[list[Any]]) -> None:
        for line in range(151, 1, -1):  # 2~151행, 150건
            set_cell(rows, line, "avg_fill_pct", "=1+1")

    view = _upload_edited(client, root, "bin_hourly", edit, xlsx=False)

    assert view["valid"] is False
    assert view["error_count"] == 150
    assert len(view["errors"]) == 100
    assert [error["row"] for error in view["errors"]] == list(range(2, 102))
    assert {error["field"] for error in view["errors"]} == {"avg_fill_pct"}
    assert upload_record(db_session, view["upload_id"]).error_count == 150


def test_csv_row_with_wrong_column_count_is_one_row_error(client: TestClient, root: Tokens) -> None:
    def edit(rows: list[list[Any]]) -> None:
        rows[3] = rows[3][:-2]  # 4행: 열 2개 모자람
        rows[5] = [*rows[5], "extra"]  # 6행: 열 1개 많음

    view = _upload_edited(client, root, "bin_latest", edit, xlsx=False)

    assert [(error["row"], error["field"]) for error in view["errors"]] == [(4, None), (6, None)]
    assert "헤더 12개, 이 행 10개" in view["errors"][0]["reason"]
    # 열 개수가 다른 행은 다른 열을 검사하지 않고 있는 칸만 미리보기에 보인다(모자란 칸은 null)
    assert view["preview_rows"][2]["fill_pct"] == "69.95"
    assert view["preview_rows"][2]["threshold_pct"] is None
    assert view["preview_rows"][2]["is_over_threshold"] is None
