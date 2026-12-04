"""관리자 수거함 목록·상세: 실제 SYNCBOX 결과로 filters·탭·건수·정렬·페이지·상세(스토리 ⑦-2
AC-2·AC-3·AC-4·AC-5).

샘플 master.csv를 적재하고 11/28 묶음, 11/29 묶음을 이 순서로 반영한 뒤 관리자 경로(전체 범위)를
확인한다. 기대 값은 결과 CSV·master에서 계산한다.
"""

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import FakeClock, Tokens
from tests.bin_support import (
    ADMIN_BASE,
    expected_row,
    get_filters,
    latest_rows,
    post_detail,
    post_list,
    recommended_order,
    without_open,
)
from tests.dashboard_support import (
    DAY28_TEXT,
    NO_RESULT_TEXT,
    START,
    apply_both_days,
    expected_points,
    master_bin,
    ok,
)
from tests.dashboard_support import get_filters as get_dashboard_filters
from tests.permission_support import login_as
from tests.result_support import DAY28, load_real_master

UNKNOWN_BIN = "B018"


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None, clock: FakeClock) -> Tokens:
    clock.now = START
    load_real_master(db_session)
    tokens = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    apply_both_days(client, tokens, clock)
    return tokens


def _result(client: TestClient, tokens: Tokens, **body: Any) -> dict[str, Any]:
    response = ok(post_list(client, tokens, ADMIN_BASE, period_start=DAY28_TEXT, **body))
    result = response["result"]
    assert result is not None
    return result


def _ids(result: dict[str, Any]) -> list[str]:
    return [item["bin_id"] for item in result["items"]]


def _all_pages(client: TestClient, tokens: Tokens, **body: Any) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    page = 1
    while True:
        result = _result(client, tokens, size=50, page=page, **body)
        items += result["items"]
        if page * 50 >= result["total"]:
            return items
        page += 1


def _csv_rows() -> dict[str, dict[str, Any]]:
    return {row["bin_id"]: expected_row(row) for row in latest_rows(DAY28)}


# ---- AC-2: filters ----


def test_admin_filters_extend_dashboard_filters_with_bin_types(
    client: TestClient, root: Tokens
) -> None:
    dashboard = ok(get_dashboard_filters(client, root, "/api/v1/admin/dashboard"))

    filters = ok(get_filters(client, root, ADMIN_BASE))

    assert set(filters) == {"scope", "zones", "periods", "default_period_start", "bin_types"}
    assert {key: value for key, value in filters.items() if key != "bin_types"} == dashboard
    assert filters["bin_types"] == ["종이팩", "투명페트병"]


# ---- AC-3: 탭·건수 ----


def test_counts_without_conditions(client: TestClient, root: Tokens) -> None:
    result = _result(client, root, tab="all")

    assert result["counts"] == {"recommended": 10, "all": 108, "unknown": 12}
    assert result["total"] == 108
    assert [file["file_name"] for file in result["files"]] == ["bin_latest.csv", "bin_hourly.csv"]


def test_recommended_tab_is_fixed_excess_fill_bin_id_order(
    client: TestClient, root: Tokens
) -> None:
    expected = recommended_order(DAY28)
    rows = _csv_rows()

    default = _result(client, root, tab="recommended", size=50)
    sorted_by_id = _result(
        client, root, tab="recommended", size=50, sort={"key": "bin_id", "direction": "asc"}
    )
    sorted_by_fill = _result(
        client, root, tab="recommended", size=50, sort={"key": "fill_pct", "direction": "asc"}
    )

    assert len(expected) == 10
    assert _ids(default) == expected
    assert _ids(sorted_by_id) == expected
    assert _ids(sorted_by_fill) == expected
    assert default["total"] == 10
    assert [without_open(item) for item in default["items"]] == [rows[i] for i in expected]
    for item in default["items"]:  # excess = fill − threshold, JSON 수
        assert item["is_over_threshold"] == 1
        assert isinstance(item["fill_pct"], float)
        assert item["excess_pct"] == pytest.approx(item["fill_pct"] - item["threshold_pct"])


def test_default_tab_is_recommended(client: TestClient, root: Tokens) -> None:
    result = _result(client, root)

    assert _ids(result) == recommended_order(DAY28)


@pytest.mark.parametrize(("status", "flag", "count"), [("over", 1, 10), ("normal", 0, 98)])
def test_all_tab_status_filter(
    client: TestClient, root: Tokens, status: str, flag: int, count: int
) -> None:
    items = _all_pages(client, root, tab="all", status=status)

    assert len(items) == count
    assert {item["is_over_threshold"] for item in items} == {flag}
    assert _result(client, root, tab="all", status=status)["counts"] == {
        "recommended": 10,
        "all": 108,
        "unknown": 12,
    }


def test_status_is_ignored_outside_all_tab(client: TestClient, root: Tokens) -> None:
    assert _result(client, root, tab="recommended", status="normal")["total"] == 10
    assert _result(client, root, tab="unknown", status="over")["total"] == 12


def test_all_tab_excludes_unknown(client: TestClient, root: Tokens) -> None:
    items = _all_pages(client, root, tab="all")

    assert len(items) == 108
    assert None not in {item["is_over_threshold"] for item in items}


def test_unknown_tab_rows_have_null_values(client: TestClient, root: Tokens) -> None:
    rows = _csv_rows()
    expected = sorted(bin_id for bin_id, row in rows.items() if row["is_over_threshold"] is None)

    result = _result(client, root, tab="unknown")

    assert _ids(result) == expected
    assert len(expected) == 12
    for item in result["items"]:
        assert item["fill_pct"] is None
        assert item["excess_pct"] is None
        assert item["is_over_threshold"] is None
        assert item["measured_at"] is None
        assert without_open(item) == rows[item["bin_id"]]


@pytest.mark.parametrize("key", ["fill_pct", "excess_pct", "measured_at"])
def test_unknown_tab_rejects_value_sort_keys(client: TestClient, root: Tokens, key: str) -> None:
    response = post_list(
        client,
        root,
        ADMIN_BASE,
        period_start=DAY28_TEXT,
        tab="unknown",
        sort={"key": key, "direction": "desc"},
    )

    assert response.status_code == 400, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["field"] == "sort"


@pytest.mark.parametrize("key", ["bin_id", "bin_name", "zone", "last_collected_at"])
def test_unknown_tab_accepts_its_sort_keys(client: TestClient, root: Tokens, key: str) -> None:
    result = _result(client, root, tab="unknown", sort={"key": key, "direction": "desc"})

    assert result["total"] == 12


def test_conditions_recount_tabs(client: TestClient, root: Tokens) -> None:
    rows = list(_csv_rows().values())

    def expected_counts(selected: list[dict[str, Any]]) -> dict[str, int]:
        return {
            "recommended": sum(row["is_over_threshold"] == 1 for row in selected),
            "all": sum(row["is_over_threshold"] is not None for row in selected),
            "unknown": sum(row["is_over_threshold"] is None for row in selected),
        }

    by_zone = _result(client, root, tab="all", zone_id="PZ003")
    by_type = _result(client, root, tab="all", bin_type="투명페트병")
    by_keyword = _result(client, root, tab="all", keyword="B01")

    assert by_zone["counts"] == expected_counts([r for r in rows if r["zone_id"] == "PZ003"])
    assert by_type["counts"] == expected_counts([r for r in rows if r["bin_type"] == "투명페트병"])
    assert by_keyword["counts"] == expected_counts([r for r in rows if "B01" in r["bin_id"]])
    assert sum(by_type["counts"][key] for key in ("all", "unknown")) == 40
    assert {item["zone_id"] for item in by_zone["items"]} == {"PZ003"}
    assert {item["bin_type"] for item in by_type["items"]} == {"투명페트병"}


def test_period_without_current_result_is_null(client: TestClient, root: Tokens) -> None:
    response = ok(post_list(client, root, ADMIN_BASE, period_start=NO_RESULT_TEXT, tab="all"))

    assert response == {
        "period_start": NO_RESULT_TEXT,
        "period_end": "2026-11-27 12:00:00",
        "result": None,
    }


# ---- AC-4: 정렬·페이지 ----


def test_default_sort_is_bin_id_asc(client: TestClient, root: Tokens) -> None:
    items = _all_pages(client, root, tab="all")

    ids = [item["bin_id"] for item in items]
    assert ids == sorted(ids)


@pytest.mark.parametrize("direction", ["asc", "desc"])
def test_last_collected_at_sort_puts_nulls_last_with_bin_id_ties(
    client: TestClient, root: Tokens, direction: str
) -> None:
    rows = [row for row in _csv_rows().values() if row["is_over_threshold"] is not None]
    present = [row for row in rows if row["last_collected_at"] is not None]
    present.sort(key=lambda row: row["bin_id"])
    present.sort(key=lambda row: row["last_collected_at"], reverse=direction == "desc")
    missing = sorted(row["bin_id"] for row in rows if row["last_collected_at"] is None)

    items = _all_pages(
        client, root, tab="all", sort={"key": "last_collected_at", "direction": direction}
    )

    assert missing  # 11/28에는 last_collected_at이 빈 행이 있다
    assert [item["bin_id"] for item in items] == [row["bin_id"] for row in present] + missing


@pytest.mark.parametrize("direction", ["asc", "desc"])
def test_zone_sort_uses_zone_name_then_zone_id_then_bin_id(
    client: TestClient, root: Tokens, direction: str
) -> None:
    rows = [row for row in _csv_rows().values() if row["is_over_threshold"] is not None]
    rows.sort(key=lambda row: row["bin_id"])
    rows.sort(key=lambda row: (row["zone_name"], row["zone_id"]), reverse=direction == "desc")

    items = _all_pages(client, root, tab="all", sort={"key": "zone", "direction": direction})

    assert [item["bin_id"] for item in items] == [row["bin_id"] for row in rows]


@pytest.mark.parametrize("direction", ["asc", "desc"])
def test_fill_pct_sort(client: TestClient, root: Tokens, direction: str) -> None:
    rows = [row for row in _csv_rows().values() if row["is_over_threshold"] is not None]
    rows.sort(key=lambda row: row["bin_id"])
    rows.sort(key=lambda row: row["fill_pct"], reverse=direction == "desc")

    items = _all_pages(client, root, tab="all", sort={"key": "fill_pct", "direction": direction})

    assert [item["bin_id"] for item in items] == [row["bin_id"] for row in rows]


def test_size_10_page_2_is_rows_11_to_20(client: TestClient, root: Tokens) -> None:
    every = [item["bin_id"] for item in _all_pages(client, root, tab="all")]

    result = _result(client, root, tab="all", size=10, page=2)

    assert _ids(result) == every[10:20]
    assert (result["page"], result["size"], result["total"]) == (2, 10, 108)


def test_page_beyond_last_is_clamped(client: TestClient, root: Tokens) -> None:
    every = [item["bin_id"] for item in _all_pages(client, root, tab="all")]

    result = _result(client, root, tab="all", size=10, page=99)

    assert result["page"] == 11
    assert _ids(result) == every[100:]


def test_keyword_without_match_is_empty_page(client: TestClient, root: Tokens) -> None:
    result = _result(client, root, tab="all", keyword="없는수거함", page=5)

    assert result["counts"] == {"recommended": 0, "all": 0, "unknown": 0}
    assert (result["total"], result["page"], result["items"]) == (0, 1, [])


def test_keyword_is_case_insensitive_partial_match(client: TestClient, root: Tokens) -> None:
    expected = sorted(bin_id for bin_id in _csv_rows() if bin_id.startswith("B00"))

    found = _all_pages(client, root, tab="all", keyword="  b00  ")
    unknown = _all_pages(client, root, tab="unknown", keyword="b00")

    assert sorted(item["bin_id"] for item in found + unknown) == expected


def test_keyword_matches_bin_name(client: TestClient, root: Tokens) -> None:
    result = _result(client, root, tab="all", keyword="금촌2동", size=50)

    assert {item["zone_id"] for item in result["items"]} == {"PZ001"}


@pytest.mark.parametrize("keyword", ["%", "_", "B0%1", "B_01"])
def test_keyword_like_wildcards_are_literal(client: TestClient, root: Tokens, keyword: str) -> None:
    result = _result(client, root, tab="all", keyword=keyword)

    assert result["counts"] == {"recommended": 0, "all": 0, "unknown": 0}
    assert result["items"] == []


def test_blank_keyword_is_no_condition(client: TestClient, root: Tokens) -> None:
    assert _result(client, root, tab="all", keyword="   ")["total"] == 108


# ---- AC-5: 상세 ----


def test_detail_of_b001(client: TestClient, root: Tokens) -> None:
    [csv_row] = [row for row in latest_rows(DAY28) if row["bin_id"] == "B001"]
    expected = expected_row(csv_row)

    detail = ok(post_detail(client, root, ADMIN_BASE, period_start=DAY28_TEXT, bin_id="B001"))

    assert detail["period_start"] == DAY28_TEXT
    assert detail["period_end"] == "2026-11-28 12:00:00"
    assert detail["bin"] == {**master_bin("B001"), "bin_type": "종이팩"}
    assert detail["latest"] == {
        key: expected[key]
        for key in ("fill_pct", "excess_pct", "is_over_threshold", "measured_at")
        + ("last_collected_at",)
    }
    assert detail["latest"]["excess_pct"] == pytest.approx(
        expected["fill_pct"] - expected["threshold_pct"]
    )
    assert detail["points"] == expected_points(DAY28, "B001")
    assert [file["file_name"] for file in detail["files"]] == ["bin_latest.csv", "bin_hourly.csv"]
    assert detail["inspection"] == {"has_open_request": False, "my_requests": []}


def test_detail_of_unknown_bin_has_null_values(client: TestClient, root: Tokens) -> None:
    detail = ok(post_detail(client, root, ADMIN_BASE, period_start=DAY28_TEXT, bin_id=UNKNOWN_BIN))

    latest = detail["latest"]
    assert latest is not None
    assert latest["fill_pct"] is None
    assert latest["excess_pct"] is None
    assert latest["is_over_threshold"] is None
    assert latest["measured_at"] is None


def test_detail_without_current_result(client: TestClient, root: Tokens) -> None:
    detail = ok(post_detail(client, root, ADMIN_BASE, period_start=NO_RESULT_TEXT, bin_id="B001"))

    assert detail["bin"]["bin_id"] == "B001"
    assert detail["latest"] is None
    assert detail["points"] == []
    assert detail["files"] == []


@pytest.mark.parametrize("bin_id", ["B999", "b001"])
def test_detail_of_missing_bin_is_404(client: TestClient, root: Tokens, bin_id: str) -> None:
    response = post_detail(client, root, ADMIN_BASE, period_start=DAY28_TEXT, bin_id=bin_id)

    assert response.status_code == 404
    assert response.json() == {"code": "BIN_NOT_FOUND", "message": "수거함을 찾을 수 없습니다."}
