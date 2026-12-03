"""대시보드 테스트 공통 도구: 경로, 실제 SYNCBOX 결과 반영, 결과 CSV·master에서 기대 값 계산.

`재활용_수거_우선순위/` 아래 파일은 읽기만 한다.
"""

import csv
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from tests.auth_support import FakeClock, Tokens
from tests.permission_support import call
from tests.result_support import DAY28, DAY29, MASTER_CSV, applied, apply, ready_batch

USER_BASE = "/api/v1/dashboard"
ADMIN_BASE = "/api/v1/admin/dashboard"
BASES = (USER_BASE, ADMIN_BASE)
DAY28_TEXT = "2026-11-28 00:00:00"
DAY29_TEXT = "2026-11-29 00:00:00"
NO_RESULT_TEXT = "2026-11-27 00:00:00"
START = datetime(2026, 12, 4, 9, 0, 0)


def filters_url(base: str) -> str:
    return f"{base}/filters"


def summary_url(base: str) -> str:
    return f"{base}/summary"


def bin_hourly_url(base: str) -> str:
    return f"{base}/bin-hourly"


def get_filters(client: TestClient, tokens: Tokens | None, base: str) -> httpx.Response:
    return call(client, tokens, "GET", filters_url(base))


def post_summary(
    client: TestClient, tokens: Tokens | None, base: str, **body: Any
) -> httpx.Response:
    return call(client, tokens, "POST", summary_url(base), json=body)


def post_bin_hourly(
    client: TestClient, tokens: Tokens | None, base: str, **body: Any
) -> httpx.Response:
    return call(client, tokens, "POST", bin_hourly_url(base), json=body)


def ok(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == 200, response.text
    return response.json()


def bad_request(response: httpx.Response) -> tuple[str, str]:
    """400 응답의 (code, field)."""
    assert response.status_code == 400, response.text
    body = response.json()
    return body["code"], body.get("field")


def apply_folder(
    client: TestClient, tokens: Tokens, folder: Path, extension: str = "csv"
) -> dict[str, Any]:
    """폴더의 두 결과 파일로 묶음을 만들어 반영한다(outcome applied)."""
    batch = ready_batch(client, tokens, folder, extension)
    result = applied(apply(client, tokens, batch["batch_id"]))
    assert result["outcome"] == "applied", result
    return batch


def apply_both_days(client: TestClient, tokens: Tokens, clock: FakeClock) -> None:
    """11/28 묶음을 반영하고 1분 뒤 11/29 묶음을 반영한다(반영 시각이 다르다)."""
    apply_folder(client, tokens, DAY28)
    clock.advance(minutes=1)
    apply_folder(client, tokens, DAY29)


# ---- 기대 값(CSV에서 계산) ----


def csv_dicts(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8-sig", newline="") as source:
        return list(csv.DictReader(source))


def master_zones() -> list[dict[str, str]]:
    """master.csv의 구역(zone_id 순, 구역마다 처음 나온 이름)."""
    zones: dict[str, str] = {}
    for row in csv_dicts(MASTER_CSV):
        zones.setdefault(row["zone_id"], row["zone_name"])
    return [{"zone_id": zone_id, "zone_name": name} for zone_id, name in sorted(zones.items())]


def master_bin(bin_id: str) -> dict[str, Any]:
    [row] = [row for row in csv_dicts(MASTER_CSV) if row["bin_id"] == bin_id]
    return {
        "bin_id": row["bin_id"],
        "bin_name": row["bin_name"],
        "zone_id": row["zone_id"],
        "zone_name": row["zone_name"],
        "threshold_pct": float(row["threshold_pct"]),
    }


def master_zone_of(bin_id: str) -> str:
    return str(master_bin(bin_id)["zone_id"])


def rate(over: int, measurements: int) -> float | None:
    return None if measurements == 0 else over / measurements * 100


def _counts(latest: list[dict[str, str]], hourly: list[dict[str, str]]) -> dict[str, Any]:
    measurements = sum(int(row["measurement_count"]) for row in hourly)
    over = sum(int(row["over_count"]) for row in hourly)
    return {
        "bin_count": len(latest),
        "over_bin_count": sum(row["is_over_threshold"] == "1" for row in latest),
        "unknown_bin_count": sum(row["is_over_threshold"] == "" for row in latest),
        "measurement_count": measurements,
        "over_count": over,
        "over_rate_pct": rate(over, measurements),
    }


def expected_result(folder: Path, zone_ids: set[str] | None = None) -> dict[str, Any]:
    """결과 CSV 두 개에서 계산한 summary `result`(files 제외). `zone_ids`면 그 구역만."""
    latest = csv_dicts(folder / "bin_latest.csv")
    hourly = csv_dicts(folder / "bin_hourly.csv")
    if zone_ids is not None:
        latest = [row for row in latest if row["zone_id"] in zone_ids]
        hourly = [row for row in hourly if row["zone_id"] in zone_ids]
    latest.sort(key=lambda row: (row["zone_id"], row["bin_id"]))
    names: dict[str, str] = {}
    for row in latest + hourly:
        names.setdefault(row["zone_id"], row["zone_name"])
    zones = [
        {
            "zone_id": zone_id,
            "zone_name": names[zone_id],
            **_counts(
                [row for row in latest if row["zone_id"] == zone_id],
                [row for row in hourly if row["zone_id"] == zone_id],
            ),
        }
        for zone_id in sorted(names)
    ]
    bins = [
        {
            "bin_id": row["bin_id"],
            "bin_name": row["bin_name"],
            "zone_id": row["zone_id"],
            "zone_name": row["zone_name"],
            "threshold_pct": float(row["threshold_pct"]),
        }
        for row in latest
    ]
    return {**_counts(latest, hourly), "zones": zones, "bins": bins}


def expected_points(folder: Path, bin_id: str) -> list[dict[str, Any]]:
    rows = [row for row in csv_dicts(folder / "bin_hourly.csv") if row["bin_id"] == bin_id]
    rows.sort(key=lambda row: row["hour_start"])
    return [
        {
            "hour_start": row["hour_start"],
            "measurement_count": int(row["measurement_count"]),
            "over_count": int(row["over_count"]),
            "avg_fill_pct": float(row["avg_fill_pct"]),
        }
        for row in rows
    ]


def without_files(result: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in result.items() if key != "files"}
