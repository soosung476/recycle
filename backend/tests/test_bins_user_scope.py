"""사용자 수거함 목록·상세의 담당 구역 범위(스토리 ⑦-2 AC-2 사용자 부분·AC-5 404·AC-6, K6).

PZ001·PZ002를 배정받은 사용자는 그 두 구역의 행만으로 counts·items를 만들고, 다른 구역 bin_id는
응답 어디에도 없다. 담당 밖 zone_id는 400, 담당 밖 수거함 상세는 없는 수거함과 같은 404다.
"""

import json
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import FakeClock, Tokens
from tests.bin_support import (
    USER_BASE,
    assign_zones,
    expected_row,
    get_filters,
    latest_rows,
    post_detail,
    post_list,
    without_open,
)
from tests.dashboard_support import (
    DAY28_TEXT,
    START,
    apply_both_days,
    bad_request,
    master_zones,
    ok,
)
from tests.permission_support import login_as
from tests.result_support import DAY28, MASTER_CSV, load_real_master

ASSIGNED = {"PZ001", "PZ002"}
NOT_FOUND = {"code": "BIN_NOT_FOUND", "message": "수거함을 찾을 수 없습니다."}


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


@pytest.fixture
def user(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    return login_as(client, db_session, RoleCode.USER)


@pytest.fixture
def assigned(client: TestClient, db_session: Session, root: Tokens, user: Tokens) -> Tokens:
    assign_zones(client, db_session, root, sorted(ASSIGNED))
    return user


def _outside_bin_ids() -> set[str]:
    with MASTER_CSV.open(encoding="utf-8-sig") as source:
        lines = source.read().splitlines()[1:]
    return {line.split(",")[0] for line in lines if line.split(",")[2] not in ASSIGNED}


def _pages(client: TestClient, tokens: Tokens, tab: str) -> list[dict[str, Any]]:
    result = ok(post_list(client, tokens, USER_BASE, period_start=DAY28_TEXT, tab=tab, size=50))[
        "result"
    ]
    assert result["total"] <= 50
    return result["items"]


def test_user_filters_bin_types_are_assigned_zone_types(
    client: TestClient, assigned: Tokens
) -> None:
    filters = ok(get_filters(client, assigned, USER_BASE))

    assert filters["scope"] == "assigned"
    assert filters["zones"] == [zone for zone in master_zones() if zone["zone_id"] in ASSIGNED]
    assert filters["bin_types"] == ["종이팩"]


def test_user_filters_of_pet_bottle_zone(
    client: TestClient, db_session: Session, root: Tokens, user: Tokens
) -> None:
    assign_zones(client, db_session, root, ["PZ011"])

    assert ok(get_filters(client, user, USER_BASE))["bin_types"] == ["투명페트병"]


def test_user_list_uses_only_assigned_zones(client: TestClient, assigned: Tokens) -> None:
    rows = [expected_row(row) for row in latest_rows(DAY28) if row["zone_id"] in ASSIGNED]
    outside = _outside_bin_ids()

    response = post_list(client, assigned, USER_BASE, period_start=DAY28_TEXT, tab="all")
    result = ok(response)["result"]
    items = [item for tab in ("all", "unknown") for item in _pages(client, assigned, tab)]

    assert result["counts"] == {
        "recommended": sum(row["is_over_threshold"] == 1 for row in rows),
        "all": sum(row["is_over_threshold"] is not None for row in rows),
        "unknown": sum(row["is_over_threshold"] is None for row in rows),
    }
    assert sorted((without_open(item) for item in items), key=lambda r: r["bin_id"]) == sorted(
        rows, key=lambda r: r["bin_id"]
    )
    text = response.text + json.dumps(items)
    assert len(outside) == 104
    assert not [bin_id for bin_id in outside if f'"{bin_id}"' in text]


def test_user_zone_outside_assignment_is_400(client: TestClient, assigned: Tokens) -> None:
    response = post_list(
        client, assigned, USER_BASE, period_start=DAY28_TEXT, tab="all", zone_id="PZ003"
    )

    assert bad_request(response) == ("VALIDATION_ERROR", "zone_id")


def test_user_bin_type_outside_assignment_is_400(client: TestClient, assigned: Tokens) -> None:
    response = post_list(
        client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_type="투명페트병"
    )

    assert bad_request(response) == ("VALIDATION_ERROR", "bin_type")


def test_user_without_zones_gets_null_result(client: TestClient, user: Tokens) -> None:
    response = ok(post_list(client, user, USER_BASE, period_start=DAY28_TEXT, tab="all"))

    assert response["result"] is None
    assert ok(get_filters(client, user, USER_BASE))["bin_types"] == []


def test_user_detail_inside_assignment(client: TestClient, assigned: Tokens) -> None:
    detail = ok(post_detail(client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_id="B004"))

    assert detail["bin"]["zone_id"] == "PZ001"
    assert detail["latest"] is not None
    assert detail["inspection"] == {"has_open_request": False, "my_requests": []}


@pytest.mark.parametrize("bin_id", ["B018", "B999"])
def test_user_detail_outside_assignment_is_same_404(
    client: TestClient, assigned: Tokens, bin_id: str
) -> None:
    response = post_detail(client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_id=bin_id)

    assert response.status_code == 404
    assert response.json() == NOT_FOUND
