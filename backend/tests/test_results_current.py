"""현재 결과 조회와 반영된 행 검색(스토리 ⑥-2 AC-7, R-7, 명세 5절 '전처리 결과 관리').

11/28(XLSX)·11/29(CSV) 두 기간을 반영한 뒤 `bin-latest/search`·`bin-hourly/search`를 확인한다.
"""

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import Tokens
from tests.permission_support import call, login_as
from tests.result_support import (
    ACTIVE,
    DAY28,
    DAY29,
    HOURLY_SEARCH,
    LATEST_SEARCH,
    applied,
    apply,
    load_real_master,
    read_csv,
    ready_batch,
)

DAY28_TEXT = "2026-11-28 00:00:00"
DAY29_TEXT = "2026-11-29 00:00:00"


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    for folder, extension in ((DAY28, "xlsx"), (DAY29, "csv")):
        batch = ready_batch(client, tokens, folder, extension)
        assert applied(apply(client, tokens, batch["batch_id"]))["outcome"] == "applied"
    return tokens


def _search(client: TestClient, tokens: Tokens, url: str, **body: Any) -> dict[str, Any]:
    response = call(client, tokens, "POST", url, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _csv_rows(path: Any) -> list[dict[str, str]]:
    rows = read_csv(path)
    return [dict(zip(rows[0], row, strict=True)) for row in rows[1:]]


def test_latest_search_returns_all_header_columns_as_json_values(
    client: TestClient, root: Tokens
) -> None:
    page = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, bin_id="B001")

    assert page == {
        "items": [
            {
                "period_start": "2026-11-28 00:00:00",
                "period_end": "2026-11-28 12:00:00",
                "zone_id": "PZ001",
                "zone_name": "금촌2동 행정복지센터",
                "bin_id": "B001",
                "bin_name": "금촌2동 행정복지센터 실습 1호",
                "bin_type": "종이팩",
                "measured_at": "2026-09-24 22:00:00",
                "last_collected_at": None,
                "fill_pct": 55.17,
                "threshold_pct": 80,
                "is_over_threshold": 0,
            }
        ],
        "total": 1,
        "page": 1,
        "size": 20,
    }


def test_unconfirmed_bin_stays_null_not_zero(client: TestClient, root: Tokens) -> None:
    page = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, bin_id="B018")

    [item] = page["items"]
    assert item["fill_pct"] is None
    assert item["is_over_threshold"] is None
    assert item["measured_at"] is None
    assert item["last_collected_at"] == "2026-11-28 11:51:57"
    assert item["threshold_pct"] == 75


def test_latest_search_filters_and_pages_in_zone_then_bin_order(
    client: TestClient, root: Tokens
) -> None:
    expected = sorted(
        (row["zone_id"], row["bin_id"]) for row in _csv_rows(DAY28 / "bin_latest.csv")
    )

    first = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, page=1, size=100)
    second = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, page=2, size=100)

    assert (first["total"], first["page"], first["size"], len(first["items"])) == (120, 1, 100, 100)
    assert (second["total"], second["page"], len(second["items"])) == (120, 2, 20)
    found = [(item["zone_id"], item["bin_id"]) for item in first["items"] + second["items"]]
    assert found == expected
    assert {item["period_start"] for item in first["items"] + second["items"]} == {DAY28_TEXT}

    zone = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, zone_id=" PZ003 ")
    assert zone["total"] == 8
    assert {item["zone_id"] for item in zone["items"]} == {"PZ003"}
    assert [item["bin_id"] for item in zone["items"]] == sorted(
        item["bin_id"] for item in zone["items"]
    )
    both = _search(
        client, root, LATEST_SEARCH, period_start=DAY28_TEXT, zone_id="PZ003", bin_id="B018"
    )
    assert [item["bin_id"] for item in both["items"]] == ["B018"]
    mismatch = _search(
        client, root, LATEST_SEARCH, period_start=DAY28_TEXT, zone_id="PZ001", bin_id="B018"
    )
    assert (mismatch["items"], mismatch["total"]) == ([], 0)
    lowercase = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, bin_id="b001")
    assert lowercase["total"] == 0  # 정확히 일치(대소문자 구분)
    blank = _search(client, root, LATEST_SEARCH, period_start=DAY28_TEXT, zone_id=" ", size=1)
    assert blank["total"] == 120  # 빈 값은 조건 없음


def test_latest_search_reads_only_the_requested_period(client: TestClient, root: Tokens) -> None:
    day29 = _search(client, root, LATEST_SEARCH, period_start=DAY29_TEXT, size=100)

    assert day29["total"] == 120
    assert {item["period_end"] for item in day29["items"]} == {"2026-11-29 12:00:00"}
    expected = {row["bin_id"]: row["fill_pct"] for row in _csv_rows(DAY29 / "bin_latest.csv")}
    for item in day29["items"]:
        raw = expected[item["bin_id"]]
        assert item["fill_pct"] == (None if raw == "" else float(raw))


def test_hourly_search_orders_by_zone_bin_hour(client: TestClient, root: Tokens) -> None:
    expected = sorted(
        (row["zone_id"], row["bin_id"], row["hour_start"])
        for row in _csv_rows(DAY28 / "bin_hourly.csv")
    )

    items: list[dict[str, Any]] = []
    for page in range(1, 5):
        result = _search(client, root, HOURLY_SEARCH, period_start=DAY28_TEXT, page=page, size=100)
        assert result["total"] == 344
        items.extend(result["items"])

    assert [(item["zone_id"], item["bin_id"], item["hour_start"]) for item in items] == expected
    first = items[0]
    assert first == {
        "period_start": "2026-11-28 00:00:00",
        "period_end": "2026-11-28 12:00:00",
        "zone_id": "PZ001",
        "zone_name": "금촌2동 행정복지센터",
        "bin_id": "B004",
        "bin_name": "금촌2동 행정복지센터 실습 4호",
        "hour_start": "2026-11-28 01:00:00",
        "measurement_count": 1,
        "over_count": 0,
        "avg_fill_pct": 68.6,
    }
    zone = _search(client, root, HOURLY_SEARCH, period_start=DAY28_TEXT, zone_id="PZ001")
    assert zone["total"] == 14
    one_bin = _search(client, root, HOURLY_SEARCH, period_start=DAY28_TEXT, bin_id="B004")
    assert [item["hour_start"][11:13] for item in one_bin["items"]] == ["01", "02", "09"]
    day29 = _search(client, root, HOURLY_SEARCH, period_start=DAY29_TEXT, size=1)
    assert day29["total"] == 306


@pytest.mark.parametrize("url", [LATEST_SEARCH, HOURLY_SEARCH])
def test_period_without_current_result_is_empty(client: TestClient, root: Tokens, url: str) -> None:
    page = _search(client, root, url, period_start="2026-11-30 00:00:00")

    assert page == {"items": [], "total": 0, "page": 1, "size": 20}


@pytest.mark.parametrize("url", [LATEST_SEARCH, HOURLY_SEARCH])
@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({"period_start": "2026-11-28T00:00:00"}, "INVALID_DATETIME"),
        ({"period_start": "2026-11-28"}, "INVALID_DATETIME"),
        ({"period_start": "2026-11-28 00:30:00"}, "VALIDATION_ERROR"),
        ({"period_start": "2026-11-28 00:00:01"}, "VALIDATION_ERROR"),
        ({}, "VALIDATION_ERROR"),
    ],
)
def test_invalid_period_start_is_400_on_period_start(
    client: TestClient, root: Tokens, url: str, body: dict[str, Any], code: str
) -> None:
    response = call(client, root, "POST", url, json=body)

    assert response.status_code == 400, response.text
    assert (response.json()["code"], response.json()["field"]) == (code, "period_start")


def test_unknown_field_and_bad_page_are_400(client: TestClient, root: Tokens) -> None:
    unknown = call(
        client, root, "POST", LATEST_SEARCH, json={"period_start": DAY28_TEXT, "zone": "PZ001"}
    )
    too_big = call(
        client, root, "POST", HOURLY_SEARCH, json={"period_start": DAY28_TEXT, "size": 101}
    )

    assert unknown.status_code == 400
    assert unknown.json()["field"] == "zone"
    assert too_big.status_code == 400
    assert too_big.json()["field"] == "size"


def test_active_lists_periods_newest_first_with_current_files_only(
    client: TestClient, root: Tokens
) -> None:
    response = call(client, root, "GET", ACTIVE)

    assert response.status_code == 200, response.text
    periods = response.json()["periods"]
    assert [(period["period_start"], period["period_end"]) for period in periods] == [
        (DAY29_TEXT, "2026-11-29 12:00:00"),
        (DAY28_TEXT, "2026-11-28 12:00:00"),
    ]
    for period in periods:
        assert set(period) == {"period_start", "period_end", "applied_at", "uploaded_at", "files"}
        assert [file["result_type"] for file in period["files"]] == ["bin_latest", "bin_hourly"]
        assert period["uploaded_at"] == max(file["uploaded_at"] for file in period["files"])
    assert [(file["file_format"], file["row_count"]) for file in periods[0]["files"]] == [
        ("csv", 120),
        ("csv", 306),
    ]


def test_active_is_empty_before_any_apply(
    client: TestClient, db_session: Session, seeded: None
) -> None:
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)

    response = call(client, tokens, "GET", ACTIVE)

    assert response.status_code == 200
    assert response.json() == {"periods": []}
