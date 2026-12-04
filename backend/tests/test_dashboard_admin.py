"""관리자 대시보드: 실제 SYNCBOX 결과로 filters·summary·bin-hourly(스토리 ⑦-1 AC-1~AC-3).

샘플 master.csv를 테스트 스키마에 적재하고 `SYNCBOX_결과/`의 11/28 묶음, 11/29 묶음을 이 순서로
반영한 뒤(⑥ 테스트 지원 재사용) 관리자 경로(전체 범위)를 확인한다. 기대 값은 결과 CSV에서 계산한다.
"""

from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import FakeClock, Tokens
from tests.dashboard_support import (
    ADMIN_BASE,
    DAY28_TEXT,
    DAY29_TEXT,
    NO_RESULT_TEXT,
    START,
    apply_both_days,
    apply_folder,
    bad_request,
    expected_points,
    expected_result,
    get_filters,
    master_bin,
    master_zones,
    ok,
    post_bin_hourly,
    post_summary,
    without_files,
)
from tests.permission_support import call, login_as
from tests.result_support import (
    ACTIVE,
    DAY28,
    DAY29,
    applied,
    apply,
    column,
    created,
    csv_bytes,
    latest_csv_with_fill,
    load_real_master,
    read_csv,
    upload,
)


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
def both_days(client: TestClient, root: Tokens, at_start: FakeClock) -> Tokens:
    apply_both_days(client, root, at_start)
    return root


COUNT_KEYS = (
    "bin_count",
    "over_bin_count",
    "unknown_bin_count",
    "measurement_count",
    "over_count",
    "over_rate_pct",
)


def _active_periods(client: TestClient, tokens: Tokens) -> list[dict[str, Any]]:
    return ok(call(client, tokens, "GET", ACTIVE))["periods"]


def _summary(client: TestClient, tokens: Tokens, **body: Any) -> dict[str, Any]:
    return ok(post_summary(client, tokens, ADMIN_BASE, **body))


# ---- AC-1: filters ----


def test_filters_list_all_zones_periods_and_latest_applied_default(
    client: TestClient, both_days: Tokens
) -> None:
    filters = ok(get_filters(client, both_days, ADMIN_BASE))

    assert set(filters) == {"scope", "zones", "periods", "default_period_start"}
    assert filters["scope"] == "all"
    assert filters["zones"] == master_zones()
    assert len(filters["zones"]) == 15
    active = _active_periods(client, both_days)
    assert filters["periods"] == [
        {
            "period_start": period["period_start"],
            "period_end": period["period_end"],
            "uploaded_at": period["uploaded_at"],
        }
        for period in active
    ]
    assert [period["period_start"] for period in filters["periods"]] == [DAY29_TEXT, DAY28_TEXT]
    assert [period["period_end"] for period in filters["periods"]] == [
        "2026-11-29 12:00:00",
        "2026-11-28 12:00:00",
    ]
    for period in active:  # 두 현재 파일 업로드 시각 중 늦은 값
        assert period["uploaded_at"] == max(file["uploaded_at"] for file in period["files"])
    assert filters["default_period_start"] == DAY29_TEXT


def test_reapplying_an_older_period_makes_it_the_default(
    client: TestClient, both_days: Tokens, at_start: FakeClock
) -> None:
    at_start.advance(minutes=1)
    first = created(
        upload(client, both_days, latest_csv_with_fill("60.5"), "bin_latest.csv", "bin_latest")
    )
    hourly = (DAY28 / "bin_hourly.csv").read_bytes()
    created(
        upload(
            client,
            both_days,
            hourly,
            "bin_hourly.csv",
            "bin_hourly",
            batch_id=first["batch_id"],
        )
    )
    assert applied(apply(client, both_days, first["batch_id"]))["outcome"] == "applied"

    filters = ok(get_filters(client, both_days, ADMIN_BASE))

    assert filters["default_period_start"] == DAY28_TEXT
    # 기간 목록은 그대로 period_start 내림차순
    assert [period["period_start"] for period in filters["periods"]] == [DAY29_TEXT, DAY28_TEXT]


def test_same_applied_at_breaks_tie_by_later_period_start(client: TestClient, root: Tokens) -> None:
    # 시계를 움직이지 않아 두 기간의 반영 시각이 같다(11/29를 먼저 반영해도 11/29가 기본)
    apply_folder(client, root, DAY29)
    apply_folder(client, root, DAY28)
    periods = _active_periods(client, root)
    assert len({period["applied_at"] for period in periods}) == 1

    assert ok(get_filters(client, root, ADMIN_BASE))["default_period_start"] == DAY29_TEXT


def test_filters_without_any_result(client: TestClient, root: Tokens) -> None:
    filters = ok(get_filters(client, root, ADMIN_BASE))

    assert filters == {
        "scope": "all",
        "zones": master_zones(),
        "periods": [],
        "default_period_start": None,
    }


# ---- AC-2: summary ----


def test_summary_day28_whole_range_matches_csv(client: TestClient, both_days: Tokens) -> None:
    body = _summary(client, both_days, period_start=DAY28_TEXT, zone_id=None)

    assert (body["period_start"], body["period_end"]) == (DAY28_TEXT, "2026-11-28 12:00:00")
    result = body["result"]
    assert list(result) == [
        "files",
        "bin_count",
        "over_bin_count",
        "unknown_bin_count",
        "measurement_count",
        "over_count",
        "over_rate_pct",
        "zones",
        "bins",
    ]
    assert (result["bin_count"], result["over_bin_count"], result["unknown_bin_count"]) == (
        120,
        10,
        12,
    )
    expected = expected_result(DAY28)
    assert (result["measurement_count"], result["over_count"]) == (
        expected["measurement_count"],
        expected["over_count"],
    )
    assert result["over_rate_pct"] == result["over_count"] / result["measurement_count"] * 100
    assert without_files(result) == expected


def test_summary_zones_add_up_and_bins_are_ordered(client: TestClient, both_days: Tokens) -> None:
    result = _summary(client, both_days, period_start=DAY28_TEXT)["result"]

    zones = result["zones"]
    assert len(zones) == 15
    assert [zone["zone_id"] for zone in zones] == sorted(zone["zone_id"] for zone in zones)
    for key in COUNT_KEYS[:-1]:
        assert sum(zone[key] for zone in zones) == result[key], key
    for zone in zones:
        expected_rate = (
            None
            if zone["measurement_count"] == 0
            else zone["over_count"] / zone["measurement_count"] * 100
        )
        assert zone["over_rate_pct"] == expected_rate
    bins = result["bins"]
    assert len(bins) == 120
    keys = [(item["zone_id"], item["bin_id"]) for item in bins]
    assert keys == sorted(keys)
    assert bins[0] == master_bin("B001")
    assert isinstance(bins[0]["threshold_pct"], float | int)


def test_summary_files_are_the_current_files(client: TestClient, both_days: Tokens) -> None:
    result = _summary(client, both_days, period_start=DAY28_TEXT)["result"]
    [day28] = [p for p in _active_periods(client, both_days) if p["period_start"] == DAY28_TEXT]

    assert [(file["result_type"], file["file_name"]) for file in result["files"]] == [
        ("bin_latest", "bin_latest.csv"),
        ("bin_hourly", "bin_hourly.csv"),
    ]
    assert result["files"] == [
        {key: file[key] for key in ("result_type", "file_name", "uploaded_at")}
        for file in day28["files"]
    ]


def test_summary_day29_counts(client: TestClient, both_days: Tokens) -> None:
    result = _summary(client, both_days, period_start=DAY29_TEXT)["result"]

    assert (result["bin_count"], result["over_bin_count"], result["unknown_bin_count"]) == (
        120,
        9,
        13,
    )
    assert without_files(result) == expected_result(DAY29)


def test_summary_single_zone(client: TestClient, both_days: Tokens) -> None:
    result = _summary(client, both_days, period_start=DAY28_TEXT, zone_id="PZ001")["result"]

    assert without_files(result) == expected_result(DAY28, {"PZ001"})
    assert [zone["zone_id"] for zone in result["zones"]] == ["PZ001"]
    assert {item["zone_id"] for item in result["bins"]} == {"PZ001"}
    assert result["bin_count"] == 8
    [zone] = result["zones"]
    assert {key: zone[key] for key in COUNT_KEYS} == {key: result[key] for key in COUNT_KEYS}
    # 앞뒤 공백은 지우고, 빈 값은 범위 전체
    assert (
        _summary(client, both_days, period_start=DAY28_TEXT, zone_id=" PZ001 ")["result"] == result
    )
    assert (
        _summary(client, both_days, period_start=DAY28_TEXT, zone_id=" ")["result"]["bin_count"]
        == 120
    )


def test_summary_without_current_result_is_null(client: TestClient, both_days: Tokens) -> None:
    body = _summary(client, both_days, period_start=NO_RESULT_TEXT)

    assert body == {
        "period_start": NO_RESULT_TEXT,
        "period_end": "2026-11-27 12:00:00",
        "result": None,
    }
    with_zone = _summary(client, both_days, period_start=NO_RESULT_TEXT, zone_id="PZ001")
    assert with_zone["result"] is None


def test_summary_zone_id_is_exact_match(client: TestClient, both_days: Tokens) -> None:
    response = post_summary(client, both_days, ADMIN_BASE, period_start=DAY28_TEXT, zone_id="pz001")

    assert bad_request(response) == ("VALIDATION_ERROR", "zone_id")


# ---- AC-3: bin-hourly ----


def test_bin_hourly_points_match_csv_rows(client: TestClient, both_days: Tokens) -> None:
    body = ok(
        post_bin_hourly(client, both_days, ADMIN_BASE, period_start=DAY28_TEXT, bin_id="B004")
    )

    assert body["period_start"] == DAY28_TEXT
    assert body["period_end"] == "2026-11-28 12:00:00"
    assert body["bin"] == master_bin("B004")
    assert body["bin"]["threshold_pct"] == 90  # master.csv B004
    points = body["points"]
    assert points == expected_points(DAY28, "B004")
    # 관측 없는 시간대는 행이 없다(0으로 채우지 않음)
    assert [point["hour_start"] for point in points] == [
        "2026-11-28 01:00:00",
        "2026-11-28 02:00:00",
        "2026-11-28 09:00:00",
    ]
    assert points[0] == {
        "hour_start": "2026-11-28 01:00:00",
        "measurement_count": 1,
        "over_count": 0,
        "avg_fill_pct": 68.6,
    }


def test_bin_hourly_reads_the_requested_period(client: TestClient, both_days: Tokens) -> None:
    body = ok(
        post_bin_hourly(client, both_days, ADMIN_BASE, period_start=DAY29_TEXT, bin_id="B004")
    )

    assert body["points"] == expected_points(DAY29, "B004")


def test_bin_hourly_without_current_result_is_empty(client: TestClient, both_days: Tokens) -> None:
    body = ok(
        post_bin_hourly(client, both_days, ADMIN_BASE, period_start=NO_RESULT_TEXT, bin_id="B004")
    )

    assert body == {
        "period_start": NO_RESULT_TEXT,
        "period_end": "2026-11-27 12:00:00",
        "bin": master_bin("B004"),
        "points": [],
    }


@pytest.mark.parametrize("bin_id", ["B999", "b004", ""])
def test_bin_hourly_unknown_bin_is_400(client: TestClient, both_days: Tokens, bin_id: str) -> None:
    response = post_bin_hourly(
        client, both_days, ADMIN_BASE, period_start=DAY28_TEXT, bin_id=bin_id
    )

    assert bad_request(response) == ("VALIDATION_ERROR", "bin_id")


# ---- 구역별 값의 경계: 한쪽 파일에만 있는 구역, 관측 없는 구역 ----


def _without_zone(path: Any, zone_id: str) -> bytes:
    rows = read_csv(path)
    zone = column(rows[0], "zone_id")
    return csv_bytes([rows[0], *[row for row in rows[1:] if row[zone] != zone_id]])


@pytest.fixture
def partial_day28(client: TestClient, root: Tokens) -> Tokens:
    """최신 상태에는 PZ002가 없고 시간대 집계에는 PZ001이 없는 11/28 결과."""
    latest = _without_zone(DAY28 / "bin_latest.csv", "PZ002")
    hourly = _without_zone(DAY28 / "bin_hourly.csv", "PZ001")
    first = created(upload(client, root, latest, "bin_latest.csv", "bin_latest"))
    second = created(
        upload(client, root, hourly, "bin_hourly.csv", "bin_hourly", batch_id=first["batch_id"])
    )
    assert second["ready"] is True, second
    assert applied(apply(client, root, first["batch_id"]))["outcome"] == "applied"
    return root


def test_zone_without_observations_has_null_rate(client: TestClient, partial_day28: Tokens) -> None:
    result = _summary(client, partial_day28, period_start=DAY28_TEXT)["result"]
    zones = {zone["zone_id"]: zone for zone in result["zones"]}

    assert len(zones) == 15
    assert zones["PZ001"] == {
        "zone_id": "PZ001",
        "zone_name": "금촌2동 행정복지센터",
        "bin_count": 8,
        "over_bin_count": 0,
        "unknown_bin_count": 0,
        "measurement_count": 0,
        "over_count": 0,
        "over_rate_pct": None,  # 관측이 없으면 0%가 아니라 null
    }
    # 시간대 집계에만 있는 구역도 구역별 값에 나오고, 구역 합계가 전체 값과 같다
    assert zones["PZ002"]["bin_count"] == 0
    assert zones["PZ002"]["zone_name"] == "운정1동 행정복지센터"
    assert zones["PZ002"]["measurement_count"] == 32
    assert zones["PZ002"]["over_rate_pct"] == 0
    for key in COUNT_KEYS[:-1]:
        assert sum(zone[key] for zone in zones.values()) == result[key], key
    assert result["bin_count"] == 112
    assert "PZ002" not in {item["zone_id"] for item in result["bins"]}

    only_pz001 = _summary(client, partial_day28, period_start=DAY28_TEXT, zone_id="PZ001")
    assert only_pz001["result"]["measurement_count"] == 0
    assert only_pz001["result"]["over_rate_pct"] is None


def test_zone_without_latest_rows_is_null(client: TestClient, partial_day28: Tokens) -> None:
    body = _summary(client, partial_day28, period_start=DAY28_TEXT, zone_id="PZ002")

    assert body["result"] is None
