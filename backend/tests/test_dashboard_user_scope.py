"""사용자 대시보드의 담당 구역 범위(스토리 ⑦-1 AC-4, K6·K10).

PZ001·PZ002를 배정받은 사용자는 그 두 구역의 행만 보고, 담당 밖 구역·수거함은 400이다. 담당 구역이
없으면 zones []·result null이고, 배정을 바꾸면 다음 요청부터 바로 반영된다(캐시 없음).
"""

import json
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.admin_member_support import member_url
from tests.auth_support import FakeClock, Tokens, reload_member
from tests.dashboard_support import (
    DAY28_TEXT,
    DAY29_TEXT,
    NO_RESULT_TEXT,
    START,
    USER_BASE,
    apply_both_days,
    bad_request,
    expected_points,
    expected_result,
    get_filters,
    master_bin,
    master_zone_of,
    master_zones,
    ok,
    post_bin_hourly,
    post_summary,
    without_files,
)
from tests.permission_support import LOGIN_IDS, call, login_as
from tests.result_support import DAY28, DAY29, load_real_master

ASSIGNED = {"PZ001", "PZ002"}
OUTSIDE_BIN = "B018"  # PZ003
INSIDE_BIN = "B004"  # PZ001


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


def _assign(client: TestClient, db_session: Session, root: Tokens, zone_ids: list[str]) -> None:
    member_id = reload_member(db_session, LOGIN_IDS[RoleCode.USER]).id
    response = call(
        client, root, "PUT", f"{member_url(member_id)}/zones", json={"zone_ids": zone_ids}
    )
    assert response.status_code == 200, response.text


@pytest.fixture
def assigned(client: TestClient, db_session: Session, root: Tokens, user: Tokens) -> Tokens:
    _assign(client, db_session, root, sorted(ASSIGNED))
    return user


def _zone_ids_in(response: httpx.Response) -> set[str]:
    """응답 JSON 어디에든 나오는 구역 ID(담당 밖 정보가 섞이지 않았는지 보려고)."""
    found: set[str] = set()

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for key, item in value.items():
                if key == "zone_id":
                    found.add(item)
                walk(item)
        elif isinstance(value, list):
            for item in value:
                walk(item)

    walk(json.loads(response.text))
    return found


def test_filters_list_only_assigned_zones(client: TestClient, assigned: Tokens) -> None:
    response = get_filters(client, assigned, USER_BASE)
    filters = ok(response)

    assert filters["scope"] == "assigned"
    assert filters["zones"] == [zone for zone in master_zones() if zone["zone_id"] in ASSIGNED]
    assert [zone["zone_id"] for zone in filters["zones"]] == ["PZ001", "PZ002"]
    # 기간은 범위와 관계없이 현재 결과가 있는 기간
    assert [period["period_start"] for period in filters["periods"]] == [DAY29_TEXT, DAY28_TEXT]
    assert filters["default_period_start"] == DAY29_TEXT
    assert _zone_ids_in(response) == ASSIGNED


@pytest.mark.parametrize(("period_start", "folder"), [(DAY28_TEXT, DAY28), (DAY29_TEXT, DAY29)])
def test_summary_uses_only_assigned_zone_rows(
    client: TestClient, assigned: Tokens, period_start: str, folder: Any
) -> None:
    response = post_summary(client, assigned, USER_BASE, period_start=period_start, zone_id=None)
    result = ok(response)["result"]

    assert without_files(result) == expected_result(folder, ASSIGNED)
    assert result["bin_count"] == 16
    assert {zone["zone_id"] for zone in result["zones"]} == ASSIGNED
    assert {item["zone_id"] for item in result["bins"]} == ASSIGNED
    assert _zone_ids_in(response) == ASSIGNED


def test_summary_single_assigned_zone(client: TestClient, assigned: Tokens) -> None:
    response = post_summary(client, assigned, USER_BASE, period_start=DAY28_TEXT, zone_id="PZ002")

    assert without_files(ok(response)["result"]) == expected_result(DAY28, {"PZ002"})


def test_zone_outside_assignment_is_400(client: TestClient, assigned: Tokens) -> None:
    response = post_summary(client, assigned, USER_BASE, period_start=DAY28_TEXT, zone_id="PZ003")

    assert bad_request(response) == ("VALIDATION_ERROR", "zone_id")
    assert "PZ003" not in response.text


def test_bin_outside_assignment_is_400(client: TestClient, assigned: Tokens) -> None:
    assert master_zone_of(OUTSIDE_BIN) == "PZ003"

    response = post_bin_hourly(
        client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_id=OUTSIDE_BIN
    )

    assert bad_request(response) == ("VALIDATION_ERROR", "bin_id")
    assert "PZ003" not in response.text
    # 없는 수거함과 같은 응답(담당 밖 수거함의 존재를 드러내지 않음)
    unknown = post_bin_hourly(client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_id="B999")
    assert unknown.json() == response.json()


def test_bin_hourly_inside_assignment(client: TestClient, assigned: Tokens) -> None:
    body = ok(
        post_bin_hourly(client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_id=INSIDE_BIN)
    )

    assert body["bin"] == master_bin(INSIDE_BIN)
    assert body["points"] == expected_points(DAY28, INSIDE_BIN)


def test_user_without_zones_sees_nothing(client: TestClient, user: Tokens) -> None:
    filters = ok(get_filters(client, user, USER_BASE))
    summary = ok(post_summary(client, user, USER_BASE, period_start=DAY28_TEXT))

    assert (filters["scope"], filters["zones"]) == ("assigned", [])
    assert summary == {
        "period_start": DAY28_TEXT,
        "period_end": "2026-11-28 12:00:00",
        "result": None,
    }
    zone = post_summary(client, user, USER_BASE, period_start=DAY28_TEXT, zone_id="PZ001")
    assert bad_request(zone) == ("VALIDATION_ERROR", "zone_id")
    hourly = post_bin_hourly(client, user, USER_BASE, period_start=DAY28_TEXT, bin_id=INSIDE_BIN)
    assert bad_request(hourly) == ("VALIDATION_ERROR", "bin_id")


def test_summary_without_current_result_is_null_for_user(
    client: TestClient, assigned: Tokens
) -> None:
    body = ok(post_summary(client, assigned, USER_BASE, period_start=NO_RESULT_TEXT))

    assert body["result"] is None


def test_assignment_change_applies_to_the_next_request(
    client: TestClient, db_session: Session, root: Tokens, assigned: Tokens
) -> None:
    before = ok(post_summary(client, assigned, USER_BASE, period_start=DAY28_TEXT))["result"]
    assert {zone["zone_id"] for zone in before["zones"]} == ASSIGNED

    _assign(client, db_session, root, ["PZ003"])

    filters = ok(get_filters(client, assigned, USER_BASE))
    assert [zone["zone_id"] for zone in filters["zones"]] == ["PZ003"]
    after = ok(post_summary(client, assigned, USER_BASE, period_start=DAY28_TEXT))["result"]
    assert without_files(after) == expected_result(DAY28, {"PZ003"})
    removed = post_summary(client, assigned, USER_BASE, period_start=DAY28_TEXT, zone_id="PZ001")
    assert bad_request(removed) == ("VALIDATION_ERROR", "zone_id")
    assert ok(
        post_bin_hourly(client, assigned, USER_BASE, period_start=DAY28_TEXT, bin_id=OUTSIDE_BIN)
    )["points"] == expected_points(DAY28, OUTSIDE_BIN)

    _assign(client, db_session, root, [])

    assert ok(get_filters(client, assigned, USER_BASE))["zones"] == []
    assert ok(post_summary(client, assigned, USER_BASE, period_start=DAY28_TEXT))["result"] is None
