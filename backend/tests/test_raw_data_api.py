"""별도 데이터 관리 조회 API(스토리 ⑤ AC-5): 파일 목록과 파일별 원본 행 검색."""

from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.raw_data.constants import RawKind
from tests.auth_support import Tokens
from tests.permission_support import FORBIDDEN, call, login_as, put_action
from tests.raw_data_support import (
    COLLECTION_HEADER,
    MASTER_HEADER,
    MEASUREMENT_HEADER,
    load,
    load_master,
    write_csv,
)

RAW = "/api/v1/admin/raw-data"
FILES = f"{RAW}/files"
BINS = f"{RAW}/bins/search"
MEASUREMENTS = f"{RAW}/measurements/search"
COLLECTIONS = f"{RAW}/collections/search"

LOAD1 = datetime(2026, 12, 1, 10, 0, 0)
LOAD2 = datetime(2026, 12, 2, 10, 0, 0)

MEASUREMENT_ROWS = (
    "M01,B001,2026-11-28 00:00:00,10",  # 2: 시작 시각·최소 경계
    "M02,B001,2026-11-28 06:00:00,50",  # 3
    "M03,B001,2026-11-28 12:00:00,80",  # 4: 종료 시각과 같음 -> 제외
    "M04,B001,2026-11-28 11:59:59,79.99",  # 5
    "M05,B002,2026-11-28 06:00:00,50",  # 6: 다른 수거함
    "M06,B001,2026-11-27 23:59:59,50",  # 7: 시작 전
    "M07,B001,2026-11-28 08:00:00,9.99",  # 8: 최소 미만
    "M08,B001,2026-11-28 09:00:00,80.01",  # 9: 최대 초과
    "M09,B001,2026-11-28 07:00:00,80",  # 10: 최대 경계
    "M10,B002,2026-11-28 06:00:00,20",  # 11: M05와 같은 시각
    "M01,B001,2026-11-28 00:00:00,10",  # 12: DUPLICATE
    "M11,B001,2026-11-28 07:00:00,101",  # 13: INVALID
)
COLLECTION_ROWS = (
    "C01,B001,2026-11-28 01:00:00",
    "C02,B002,2026-11-28 02:00:00",
    "C03,B001,2026-11-29 00:00:00",
)


@pytest.fixture
def raw_data(db_session: Session, tmp_path: Path) -> None:
    load_master(db_session, tmp_path, LOAD1)
    second = write_csv(
        tmp_path / "master_add.csv",
        MASTER_HEADER,
        "B100,새 ALPHA 수거함,PZ009,파주 Alpha Center,종이팩,70",
    )
    load(db_session, RawKind.MASTER, second, LOAD2)
    measured = write_csv(tmp_path / "measurements.csv", MEASUREMENT_HEADER, *MEASUREMENT_ROWS)
    load(db_session, RawKind.MEASUREMENTS, measured, LOAD1)
    collected = write_csv(tmp_path / "collections.csv", COLLECTION_HEADER, *COLLECTION_ROWS)
    load(db_session, RawKind.COLLECTIONS, collected, LOAD1)


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def post(client: TestClient, tokens: Tokens, url: str, **body: Any) -> httpx.Response:
    return call(client, tokens, "POST", url, json=body)


def ids(response: httpx.Response, key: str) -> list[str]:
    assert response.status_code == 200, response.text
    return [item[key] for item in response.json()["items"]]


# ---- 파일 목록 ----


def test_files_list_headers_row_counts_and_loads(
    client: TestClient, root: Tokens, raw_data: None
) -> None:
    response = call(client, root, "GET", FILES)

    assert response.status_code == 200, response.text
    master, measurements, collections = response.json()["files"]
    assert {k: master[k] for k in ("kind", "table", "headers", "row_count", "last_loaded_at")} == {
        "kind": "master",
        "table": "raw_bins",
        "headers": ["bin_id", "bin_name", "zone_id", "zone_name", "bin_type", "threshold_pct"],
        "row_count": 5,
        "last_loaded_at": "2026-12-02 10:00:00",
    }
    assert [(load["file_name"], load["loaded_at"]) for load in master["loads"]] == [
        ("master_add.csv", "2026-12-02 10:00:00"),
        ("master.csv", "2026-12-01 10:00:00"),
    ]
    assert (measurements["kind"], measurements["table"], measurements["row_count"]) == (
        "measurements",
        "raw_bin_measurements",
        10,
    )
    assert measurements["headers"] == ["measurement_id", "bin_id", "measured_at", "fill_pct"]
    [load_item] = measurements["loads"]
    assert {k: v for k, v in load_item.items() if k != "id"} == {
        "file_name": "measurements.csv",
        "loaded_at": "2026-12-01 10:00:00",
        "total_rows": 12,
        "inserted": 10,
        "duplicates": 1,
        "conflicts": 0,
        "errors": 1,
    }
    assert (collections["kind"], collections["table"], collections["row_count"]) == (
        "collections",
        "raw_bin_collections",
        3,
    )
    assert collections["headers"] == ["collection_id", "bin_id", "collected_at"]


def test_files_before_any_load(client: TestClient, root: Tokens) -> None:
    files = call(client, root, "GET", FILES).json()["files"]

    assert [(f["kind"], f["row_count"], f["last_loaded_at"], f["loads"]) for f in files] == [
        ("master", 0, None, []),
        ("measurements", 0, None, []),
        ("collections", 0, None, []),
    ]


# ---- 측정 검색 ----


def test_measurement_filters_apply_together(
    client: TestClient, root: Tokens, raw_data: None
) -> None:
    body = {
        "bin_id": "B001",
        "fill_min": 10,
        "fill_max": 80,
        "measured_from": "2026-11-28 00:00:00",
        "measured_to": "2026-11-28 12:00:00",
    }

    response = post(client, root, MEASUREMENTS, **body)

    assert ids(response, "measurement_id") == ["M04", "M09", "M02", "M01"]
    assert (response.json()["total"], response.json()["page"], response.json()["size"]) == (
        4,
        1,
        20,
    )
    second_page = post(client, root, MEASUREMENTS, **body, page=2, size=3).json()
    assert [i["measurement_id"] for i in second_page["items"]] == ["M01"]
    assert (second_page["total"], second_page["page"], second_page["size"]) == (4, 2, 3)


def test_measurement_item_has_csv_columns_and_source(
    client: TestClient, root: Tokens, raw_data: None
) -> None:
    response = post(client, root, MEASUREMENTS, measurement_id="M04")

    assert response.json()["items"] == [
        {
            "measurement_id": "M04",
            "bin_id": "B001",
            "measured_at": "2026-11-28 11:59:59",
            "fill_pct": 79.99,
            "file_name": "measurements.csv",
            "source_row": 5,
            "loaded_at": "2026-12-01 10:00:00",
        }
    ]


def test_measurement_order_and_exact_match(
    client: TestClient, root: Tokens, raw_data: None
) -> None:
    everything = post(client, root, MEASUREMENTS, size=100)
    same_time = post(client, root, MEASUREMENTS, bin_id="B002")

    assert everything.json()["total"] == 10
    assert ids(everything, "measurement_id")[:3] == ["M03", "M04", "M08"]
    assert ids(same_time, "measurement_id") == ["M05", "M10"]  # 같은 시각이면 ID 오름차순
    assert post(client, root, MEASUREMENTS, bin_id="b001").json()["total"] == 0
    assert post(client, root, MEASUREMENTS, bin_id="B00").json()["total"] == 0
    assert ids(post(client, root, MEASUREMENTS, measurement_id=" M02 "), "measurement_id") == [
        "M02"
    ]
    assert post(client, root, MEASUREMENTS, bin_id="  ").json()["total"] == 10  # 빈 값은 조건 없음


def test_measurement_open_ended_ranges(client: TestClient, root: Tokens, raw_data: None) -> None:
    after = post(client, root, MEASUREMENTS, measured_from="2026-11-28 09:00:00")
    before = post(client, root, MEASUREMENTS, measured_to="2026-11-28 00:00:00")
    high = post(client, root, MEASUREMENTS, fill_min=80)
    exact = post(client, root, MEASUREMENTS, fill_min=50, fill_max=50)

    assert ids(after, "measurement_id") == ["M03", "M04", "M08"]
    assert ids(before, "measurement_id") == ["M06"]
    assert ids(high, "measurement_id") == ["M03", "M08", "M09"]
    assert ids(exact, "measurement_id") == ["M02", "M05", "M06"]


# ---- master 검색 ----


def test_master_partial_names_ignore_case(client: TestClient, root: Tokens, raw_data: None) -> None:
    assert ids(post(client, root, BINS, bin_name="alpha"), "bin_id") == ["B007", "B100"]
    assert ids(post(client, root, BINS, zone_name="운정1동"), "bin_id") == ["0012", "B007"]
    assert ids(post(client, root, BINS, zone_name="ALPHA center"), "bin_id") == ["B100"]
    assert post(client, root, BINS, bin_name="%").json()["total"] == 0  # 와일드카드 아님


def test_master_threshold_range_is_inclusive(
    client: TestClient, root: Tokens, raw_data: None
) -> None:
    response = post(client, root, BINS, threshold_min=80, threshold_max=85.5)

    assert ids(response, "bin_id") == ["0012", "B001"]
    assert response.json()["items"][0]["threshold_pct"] == 85.5


def test_master_exact_codes_and_loaded_period(
    client: TestClient, root: Tokens, raw_data: None
) -> None:
    assert ids(post(client, root, BINS, bin_type="투명페트병"), "bin_id") == ["B007"]
    assert ids(post(client, root, BINS, zone_id="PZ005"), "bin_id") == ["0012"]
    assert ids(post(client, root, BINS, bin_id="0012"), "bin_id") == ["0012"]
    assert post(client, root, BINS, zone_id="PZ00").json()["total"] == 0
    assert ids(post(client, root, BINS, zone_name="운정", bin_type="종이팩"), "bin_id") == ["0012"]

    second = post(
        client, root, BINS, loaded_from="2026-12-02 10:00:00", loaded_to="2026-12-02 10:00:01"
    )
    first = post(client, root, BINS, loaded_to="2026-12-02 10:00:00")

    assert ids(second, "bin_id") == ["B100"]
    assert second.json()["items"][0]["file_name"] == "master_add.csv"
    assert ids(first, "bin_id") == ["0012", "B001", "B002", "B007"]


# ---- 수거 검색 ----


def test_collection_id_and_period(client: TestClient, root: Tokens, raw_data: None) -> None:
    period = {"collected_from": "2026-11-28 00:00:00", "collected_to": "2026-11-29 00:00:00"}

    assert ids(post(client, root, COLLECTIONS, collection_id="C01", **period), "collection_id") == [
        "C01"
    ]
    assert post(client, root, COLLECTIONS, collection_id="C03", **period).json()["total"] == 0
    assert ids(post(client, root, COLLECTIONS, **period), "collection_id") == ["C02", "C01"]
    assert ids(post(client, root, COLLECTIONS, bin_id="B001"), "collection_id") == ["C03", "C01"]
    item = post(client, root, COLLECTIONS, collection_id="C02").json()["items"][0]
    assert item == {
        "collection_id": "C02",
        "bin_id": "B002",
        "collected_at": "2026-11-28 02:00:00",
        "file_name": "collections.csv",
        "source_row": 3,
        "loaded_at": "2026-12-01 10:00:00",
    }


# ---- 입력 오류 ----


@pytest.mark.parametrize(
    ("url", "body", "code", "field"),
    [
        (MEASUREMENTS, {"measured_from": "2026-11-28"}, "INVALID_DATETIME", "measured_from"),
        (MEASUREMENTS, {"measured_to": "2026-11-28T00:00:00"}, "INVALID_DATETIME", "measured_to"),
        (
            MEASUREMENTS,
            {"measured_from": "2026-11-28 00:00:00", "measured_to": "2026-11-28 00:00:00"},
            "INVALID_RANGE",
            "measured_to",
        ),
        (
            MEASUREMENTS,
            {"measured_from": "2026-11-29 00:00:00", "measured_to": "2026-11-28 00:00:00"},
            "INVALID_RANGE",
            "measured_to",
        ),
        (MEASUREMENTS, {"fill_min": 80, "fill_max": 79.99}, "INVALID_NUMBER_RANGE", "fill_max"),
        (MEASUREMENTS, {"fill_min": "abc"}, "VALIDATION_ERROR", "fill_min"),
        (BINS, {"threshold_min": 90, "threshold_max": 80}, "INVALID_NUMBER_RANGE", "threshold_max"),
        (
            BINS,
            {"loaded_from": "2026-12-02 00:00:00", "loaded_to": "2026-12-01 00:00:00"},
            "INVALID_RANGE",
            "loaded_to",
        ),
        (BINS, {"loaded_from": "2026-12-02"}, "INVALID_DATETIME", "loaded_from"),
        (
            COLLECTIONS,
            {"collected_from": "2026-11-29 00:00:00", "collected_to": "2026-11-29 00:00:00"},
            "INVALID_RANGE",
            "collected_to",
        ),
        (COLLECTIONS, {"collected_to": "2026/11/29 00:00:00"}, "INVALID_DATETIME", "collected_to"),
        (MEASUREMENTS, {"unknown": 1}, "VALIDATION_ERROR", "unknown"),
        (BINS, {"size": 101}, "VALIDATION_ERROR", "size"),
        (COLLECTIONS, {"page": 0}, "VALIDATION_ERROR", "page"),
        (BINS, {"bin_id": "B" * 51}, "VALIDATION_ERROR", "bin_id"),
    ],
)
def test_invalid_conditions_are_400_with_field(
    client: TestClient, root: Tokens, url: str, body: dict[str, Any], code: str, field: str
) -> None:
    response = post(client, root, url, **body)

    assert response.status_code == 400
    assert (response.json()["code"], response.json()["field"]) == (code, field)


def test_nan_is_rejected(client: TestClient, root: Tokens) -> None:
    response = call(
        client,
        root,
        "POST",
        MEASUREMENTS,
        content=b'{"fill_min": NaN}',
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 400
    assert response.json()["field"] == "fill_min"


# ---- 권한 ----

ENDPOINTS = [("GET", FILES), ("POST", BINS), ("POST", MEASUREMENTS), ("POST", COLLECTIONS)]


def _statuses(client: TestClient, tokens: Tokens | None) -> list[int]:
    return [
        call(client, tokens, method, url, **({"json": {}} if method == "POST" else {})).status_code
        for method, url in ENDPOINTS
    ]


def test_revoking_raw_data_read_is_403(
    client: TestClient, db_session: Session, root: Tokens, raw_data: None
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    assert _statuses(client, mid) == [200, 200, 200, 200]

    assert put_action(client, root, "mid_admin", "admin_raw_data", "read", False).status_code == 200

    assert _statuses(client, mid) == [403, 403, 403, 403]
    assert call(client, mid, "GET", FILES).json() == FORBIDDEN


def test_every_admin_role_has_default_read(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)

    assert _statuses(client, root) == [200, 200, 200, 200]
    assert _statuses(client, admin) == [200, 200, 200, 200]


def test_user_is_403_and_anonymous_is_401(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    user = login_as(client, db_session, RoleCode.USER)

    assert _statuses(client, user) == [403, 403, 403, 403]
    assert _statuses(client, None) == [401, 401, 401, 401]
