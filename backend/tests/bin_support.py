"""수거함 목록·상세·점검 요청 테스트 공통 도구: 경로, 호출, 결과 CSV·master에서 기대 값 계산.

`재활용_수거_우선순위/` 아래 파일은 읽기만 한다.
"""

from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.admin_member_support import member_url
from tests.auth_support import Tokens, reload_member
from tests.dashboard_support import csv_dicts
from tests.permission_support import LOGIN_IDS, call

USER_BASE = "/api/v1/bins"
ADMIN_BASE = "/api/v1/admin/bins"
BASES = (USER_BASE, ADMIN_BASE)
REQUESTS_URL = f"{USER_BASE}/inspection-requests"


def filters_url(base: str) -> str:
    return f"{base}/filters"


def list_url(base: str) -> str:
    return f"{base}/list"


def detail_url(base: str) -> str:
    return f"{base}/detail"


def get_filters(client: TestClient, tokens: Tokens | None, base: str) -> httpx.Response:
    return call(client, tokens, "GET", filters_url(base))


def post_list(client: TestClient, tokens: Tokens | None, base: str, **body: Any) -> httpx.Response:
    return call(client, tokens, "POST", list_url(base), json=body)


def post_detail(
    client: TestClient, tokens: Tokens | None, base: str, **body: Any
) -> httpx.Response:
    return call(client, tokens, "POST", detail_url(base), json=body)


def post_request(client: TestClient, tokens: Tokens | None, **body: Any) -> httpx.Response:
    return call(client, tokens, "POST", REQUESTS_URL, json=body)


def assign_zones(
    client: TestClient,
    db: Session,
    root: Tokens,
    zone_ids: list[str],
    login_id: str = LOGIN_IDS[RoleCode.USER],
) -> None:
    member_id = reload_member(db, login_id).id
    response = call(
        client, root, "PUT", f"{member_url(member_id)}/zones", json={"zone_ids": zone_ids}
    )
    assert response.status_code == 200, response.text


# ---- 기대 값(CSV에서 계산) ----


def _number(text: str) -> float | None:
    return None if text == "" else float(text)


def _excess(row: dict[str, str]) -> Decimal | None:
    if row["fill_pct"] == "":
        return None
    return Decimal(row["fill_pct"]) - Decimal(row["threshold_pct"])


def expected_row(row: dict[str, str]) -> dict[str, Any]:
    """bin_latest.csv 1행 -> 목록 BinRow(has_open_request 제외)."""
    excess = _excess(row)
    return {
        "bin_id": row["bin_id"],
        "bin_name": row["bin_name"],
        "zone_id": row["zone_id"],
        "zone_name": row["zone_name"],
        "bin_type": row["bin_type"],
        "fill_pct": _number(row["fill_pct"]),
        "threshold_pct": float(row["threshold_pct"]),
        "excess_pct": None if excess is None else float(excess),
        "is_over_threshold": None
        if row["is_over_threshold"] == ""
        else int(row["is_over_threshold"]),
        "measured_at": row["measured_at"] or None,
        "last_collected_at": row["last_collected_at"] or None,
    }


def latest_rows(folder: Path) -> list[dict[str, str]]:
    return csv_dicts(folder / "bin_latest.csv")


def recommended_order(folder: Path) -> list[str]:
    """초과 행의 excess desc -> fill desc -> bin_id asc 순 bin_id."""
    over = [row for row in latest_rows(folder) if row["is_over_threshold"] == "1"]
    over.sort(key=lambda row: row["bin_id"])
    over.sort(key=lambda row: (_excess(row), Decimal(row["fill_pct"])), reverse=True)
    return [row["bin_id"] for row in over]


def without_open(item: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in item.items() if key != "has_open_request"}
