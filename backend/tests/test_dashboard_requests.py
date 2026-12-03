"""대시보드 입력 오류와 권한(스토리 ⑦-1 AC-5·AC-6).

- 입력 오류: period_start 형식 위반은 400 `INVALID_DATETIME`, 정시가 아니거나 period_end(시작 +
  12시간)가 날짜 범위를 넘으면 400 `VALIDATION_ERROR`(field period_start, 500이 아님). raw_bins에
  없는 zone_id·bin_id는 400(field zone_id·bin_id). 사용자·관리자 경로 모두 같다.
- 권한: 사용자 경로는 메뉴 `dashboard` read, 관리자 경로는 `admin_dashboard` read(관리자 3역할
  전용). 회수하면 403, 역할 영역이 다르면 403, 미인증은 401.
"""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.admin_member_support import member_url
from tests.auth_support import Tokens, reload_member
from tests.dashboard_support import (
    ADMIN_BASE,
    BASES,
    DAY28_TEXT,
    USER_BASE,
    bad_request,
    bin_hourly_url,
    filters_url,
    summary_url,
)
from tests.permission_support import (
    FORBIDDEN,
    LOGIN_IDS,
    call,
    login_as,
    put_access,
    put_action,
)
from tests.result_support import load_real_master


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def user(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    tokens = login_as(client, db_session, RoleCode.USER)
    member_id = reload_member(db_session, LOGIN_IDS[RoleCode.USER]).id
    response = call(
        client, root, "PUT", f"{member_url(member_id)}/zones", json={"zone_ids": ["PZ001"]}
    )
    assert response.status_code == 200, response.text
    return tokens


@pytest.fixture
def tokens_for(root: Tokens, user: Tokens) -> dict[str, Tokens]:
    """경로별로 그 경로를 쓸 수 있는 회원."""
    return {USER_BASE: user, ADMIN_BASE: root}


def _endpoints(base: str) -> list[tuple[str, str, dict[str, Any] | None]]:
    return [
        ("GET", filters_url(base), None),
        ("POST", summary_url(base), {"period_start": DAY28_TEXT, "zone_id": None}),
        ("POST", bin_hourly_url(base), {"period_start": DAY28_TEXT, "bin_id": "B004"}),
    ]


def _statuses(client: TestClient, tokens: Tokens | None, base: str) -> list[int]:
    return [
        call(
            client, tokens, method, url, **({"json": body} if body is not None else {})
        ).status_code
        for method, url, body in _endpoints(base)
    ]


# ---- AC-5: 입력 오류 ----

_BAD_PERIODS = [
    ("2026-11-28T00:00:00", "INVALID_DATETIME"),
    ("2026-11-28", "INVALID_DATETIME"),
    (None, "INVALID_DATETIME"),
    ("2026-11-28 00:00:00+09:00", "INVALID_DATETIME"),
    ("2026-11-28 00:00:00.000", "INVALID_DATETIME"),
    (20261128, "INVALID_DATETIME"),
    ("2026-11-28 00:30:00", "VALIDATION_ERROR"),
    ("2026-11-28 00:00:01", "VALIDATION_ERROR"),
    # period_end = 시작 + 12시간이 9999-12-31 23:59:59를 넘는다(전에는 OverflowError로 500)
    ("9999-12-31 12:00:00", "VALIDATION_ERROR"),
    ("9999-12-31 23:00:00", "VALIDATION_ERROR"),
]


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(
    ("url_of", "extra"),
    [(summary_url, {"zone_id": None}), (bin_hourly_url, {"bin_id": "B004"})],
    ids=["summary", "bin-hourly"],
)
@pytest.mark.parametrize(("period_start", "code"), _BAD_PERIODS)
def test_bad_period_start_is_400_on_period_start(
    client: TestClient,
    tokens_for: dict[str, Tokens],
    base: str,
    url_of: Any,
    extra: dict[str, Any],
    period_start: Any,
    code: str,
) -> None:
    body = {"period_start": period_start, **extra}

    response = call(client, tokens_for[base], "POST", url_of(base), json=body)

    assert bad_request(response) == (code, "period_start")


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(
    ("url_of", "extra"),
    [(summary_url, {"zone_id": None}), (bin_hourly_url, {"bin_id": "B004"})],
    ids=["summary", "bin-hourly"],
)
def test_latest_representable_period_start_is_200(
    client: TestClient,
    tokens_for: dict[str, Tokens],
    base: str,
    url_of: Any,
    extra: dict[str, Any],
) -> None:
    """period_end가 날짜 범위 안인 가장 늦은 시작은 거부하지 않는다(현재 결과 없음)."""
    body = {"period_start": "9999-12-31 11:00:00", **extra}

    response = call(client, tokens_for[base], "POST", url_of(base), json=body)

    assert response.status_code == 200, response.text
    assert response.json()["period_end"] == "9999-12-31 23:00:00"


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize("url_of", [summary_url, bin_hourly_url], ids=["summary", "bin-hourly"])
def test_missing_period_start_is_400(
    client: TestClient, tokens_for: dict[str, Tokens], base: str, url_of: Any
) -> None:
    response = call(client, tokens_for[base], "POST", url_of(base), json={"bin_id": "B004"})

    assert bad_request(response) == ("VALIDATION_ERROR", "period_start")


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize("zone_id", ["PZ999", "pz001", "Z" * 51, 1])
def test_bad_zone_id_is_400_on_zone_id(
    client: TestClient, tokens_for: dict[str, Tokens], base: str, zone_id: Any
) -> None:
    body = {"period_start": DAY28_TEXT, "zone_id": zone_id}

    response = call(client, tokens_for[base], "POST", summary_url(base), json=body)

    assert bad_request(response) == ("VALIDATION_ERROR", "zone_id")


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize("bin_id", ["B999", "b004", " ", "B" * 51, None, 4])
def test_bad_bin_id_is_400_on_bin_id(
    client: TestClient, tokens_for: dict[str, Tokens], base: str, bin_id: Any
) -> None:
    body = {"period_start": DAY28_TEXT, "bin_id": bin_id}

    response = call(client, tokens_for[base], "POST", bin_hourly_url(base), json=body)

    assert bad_request(response) == ("VALIDATION_ERROR", "bin_id")


@pytest.mark.parametrize("base", BASES)
def test_missing_bin_id_and_unknown_field_are_400(
    client: TestClient, tokens_for: dict[str, Tokens], base: str
) -> None:
    tokens = tokens_for[base]

    missing = call(client, tokens, "POST", bin_hourly_url(base), json={"period_start": DAY28_TEXT})
    unknown = call(
        client,
        tokens,
        "POST",
        summary_url(base),
        json={"period_start": DAY28_TEXT, "zone": "PZ001"},
    )

    assert bad_request(missing) == ("VALIDATION_ERROR", "bin_id")
    assert bad_request(unknown) == ("VALIDATION_ERROR", "zone")


# ---- AC-6: 권한 ----


def test_default_roles_can_read_their_own_dashboard(
    client: TestClient, db_session: Session, root: Tokens, user: Tokens
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    admin = login_as(client, db_session, RoleCode.ADMIN)

    assert _statuses(client, user, USER_BASE) == [200, 200, 200]
    for tokens in (root, mid, admin):
        assert _statuses(client, tokens, ADMIN_BASE) == [200, 200, 200]


def test_revoking_user_dashboard_read_is_403(
    client: TestClient, root: Tokens, user: Tokens
) -> None:
    assert put_action(client, root, "user", "dashboard", "read", False).status_code == 200

    assert _statuses(client, user, USER_BASE) == [403, 403, 403]
    assert call(client, user, "GET", filters_url(USER_BASE)).json() == FORBIDDEN

    assert put_action(client, root, "user", "dashboard", "read", True).status_code == 200
    assert _statuses(client, user, USER_BASE) == [200, 200, 200]


def test_revoking_user_dashboard_access_is_403(
    client: TestClient, root: Tokens, user: Tokens
) -> None:
    assert put_access(client, root, "user", "dashboard", False).status_code == 200

    assert _statuses(client, user, USER_BASE) == [403, 403, 403]


def test_revoking_admin_dashboard_read_is_403_for_that_role_only(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)

    assert put_action(client, root, "admin", "admin_dashboard", "read", False).status_code == 200

    assert _statuses(client, admin, ADMIN_BASE) == [403, 403, 403]
    assert call(client, admin, "GET", filters_url(ADMIN_BASE)).json() == FORBIDDEN
    assert _statuses(client, mid, ADMIN_BASE) == [200, 200, 200]


def test_user_cannot_call_admin_dashboard(client: TestClient, user: Tokens) -> None:
    assert _statuses(client, user, ADMIN_BASE) == [403, 403, 403]


@pytest.mark.parametrize("role", [RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_admin_roles_cannot_call_user_dashboard(
    client: TestClient, db_session: Session, root: Tokens, role: RoleCode
) -> None:
    tokens = root if role is RoleCode.SUPER_ADMIN else login_as(client, db_session, role)

    assert _statuses(client, tokens, USER_BASE) == [403, 403, 403]


@pytest.mark.parametrize("base", BASES)
def test_anonymous_is_401(client: TestClient, root: Tokens, base: str) -> None:
    assert _statuses(client, None, base) == [401, 401, 401]
