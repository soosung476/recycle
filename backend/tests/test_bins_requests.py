"""수거함 목록·상세 입력 오류와 권한(스토리 ⑦-2 AC-4 입력 부분·AC-8).

- 입력 오류: period_start 형식 위반은 400 `INVALID_DATETIME`, 정시가 아니면 400 `VALIDATION_ERROR`
  (field period_start). 그 밖의 잘못된 조건은 400 `VALIDATION_ERROR`와 맞는 field.
- 권한: 사용자 경로는 메뉴 `bins` read, 관리자 경로는 `admin_bins` read(관리자 3역할 전용). 회수하면
  403, 역할 영역이 다르면 403, 미인증은 401.
"""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.auth_support import Tokens
from tests.bin_support import (
    ADMIN_BASE,
    BASES,
    USER_BASE,
    assign_zones,
    detail_url,
    filters_url,
    list_url,
)
from tests.dashboard_support import DAY28_TEXT, bad_request
from tests.permission_support import FORBIDDEN, call, login_as, put_access, put_action
from tests.result_support import load_real_master


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def user(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    tokens = login_as(client, db_session, RoleCode.USER)
    assign_zones(client, db_session, root, ["PZ001"])
    return tokens


@pytest.fixture
def tokens_for(root: Tokens, user: Tokens) -> dict[str, Tokens]:
    return {USER_BASE: user, ADMIN_BASE: root}


def _endpoints(base: str) -> list[tuple[str, str, dict[str, Any] | None]]:
    return [
        ("GET", filters_url(base), None),
        ("POST", list_url(base), {"period_start": DAY28_TEXT}),
        ("POST", detail_url(base), {"period_start": DAY28_TEXT, "bin_id": "B004"}),
    ]


def _statuses(client: TestClient, tokens: Tokens | None, base: str) -> list[int]:
    return [
        call(
            client, tokens, method, url, **({"json": body} if body is not None else {})
        ).status_code
        for method, url, body in _endpoints(base)
    ]


# ---- AC-4: 입력 오류 ----

_BAD_LIST_BODIES = [
    ({"size": 15}, ("VALIDATION_ERROR", "size")),
    ({"size": 0}, ("VALIDATION_ERROR", "size")),
    ({"page": 0}, ("VALIDATION_ERROR", "page")),
    ({"page": "x"}, ("VALIDATION_ERROR", "page")),
    ({"tab": "x"}, ("VALIDATION_ERROR", "tab")),
    ({"status": "x"}, ("VALIDATION_ERROR", "status")),
    ({"keyword": "k" * 51}, ("VALIDATION_ERROR", "keyword")),
    ({"keyword": 1}, ("VALIDATION_ERROR", "keyword")),
    ({"bin_type": "유리병"}, ("VALIDATION_ERROR", "bin_type")),
    ({"zone_id": "PZ999"}, ("VALIDATION_ERROR", "zone_id")),
    ({"sort": {"key": "x", "direction": "asc"}}, ("VALIDATION_ERROR", "sort")),
    ({"sort": {"key": "bin_id", "direction": "up"}}, ("VALIDATION_ERROR", "sort")),
    ({"sort": {"key": "bin_id"}}, ("VALIDATION_ERROR", "sort")),
    ({"sort": "bin_id"}, ("VALIDATION_ERROR", "sort")),
    ({"period_start": "2026-11-28T00:00:00"}, ("INVALID_DATETIME", "period_start")),
    ({"period_start": "2026-11-28 00:30:00"}, ("VALIDATION_ERROR", "period_start")),
    ({"page_size": 10}, ("VALIDATION_ERROR", "page_size")),
]


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(("body", "expected"), _BAD_LIST_BODIES)
def test_bad_list_input_is_400_on_field(
    client: TestClient,
    tokens_for: dict[str, Tokens],
    base: str,
    body: dict[str, Any],
    expected: tuple[str, str],
) -> None:
    response = call(
        client, tokens_for[base], "POST", list_url(base), json={"period_start": DAY28_TEXT, **body}
    )

    assert bad_request(response) == expected


@pytest.mark.parametrize("base", BASES)
def test_keyword_of_50_chars_and_allowed_sizes_are_200(
    client: TestClient, tokens_for: dict[str, Tokens], base: str
) -> None:
    for body in ({"keyword": "k" * 50}, {"size": 10}, {"size": 20}, {"size": 50}):
        response = call(
            client,
            tokens_for[base],
            "POST",
            list_url(base),
            json={"period_start": DAY28_TEXT, **body},
        )
        assert response.status_code == 200, (body, response.text)


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ({"period_start": "2026-11-28T00:00:00", "bin_id": "B004"}, "INVALID_DATETIME"),
        ({"period_start": "2026-11-28 00:30:00", "bin_id": "B004"}, "VALIDATION_ERROR"),
    ],
)
def test_bad_detail_period_is_400(
    client: TestClient,
    tokens_for: dict[str, Tokens],
    base: str,
    body: dict[str, Any],
    expected: str,
) -> None:
    response = call(client, tokens_for[base], "POST", detail_url(base), json=body)

    assert bad_request(response) == (expected, "period_start")


@pytest.mark.parametrize("base", BASES)
@pytest.mark.parametrize("bin_id", [None, " ", "B" * 51])
def test_bad_detail_bin_id_is_400(
    client: TestClient, tokens_for: dict[str, Tokens], base: str, bin_id: Any
) -> None:
    body = {"period_start": DAY28_TEXT, "bin_id": bin_id}

    response = call(client, tokens_for[base], "POST", detail_url(base), json=body)

    assert bad_request(response) == ("VALIDATION_ERROR", "bin_id")


# ---- AC-8: 권한 ----


def test_default_roles_can_read_their_own_bins(
    client: TestClient, db_session: Session, root: Tokens, user: Tokens
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    admin = login_as(client, db_session, RoleCode.ADMIN)

    assert _statuses(client, user, USER_BASE) == [200, 200, 200]
    for tokens in (root, mid, admin):
        assert _statuses(client, tokens, ADMIN_BASE) == [200, 200, 200]


def test_revoking_user_bins_read_is_403(client: TestClient, root: Tokens, user: Tokens) -> None:
    assert put_action(client, root, "user", "bins", "read", False).status_code == 200

    assert _statuses(client, user, USER_BASE) == [403, 403, 403]
    assert call(client, user, "GET", filters_url(USER_BASE)).json() == FORBIDDEN

    assert put_action(client, root, "user", "bins", "read", True).status_code == 200
    assert _statuses(client, user, USER_BASE) == [200, 200, 200]


def test_revoking_user_bins_access_is_403(client: TestClient, root: Tokens, user: Tokens) -> None:
    assert put_access(client, root, "user", "bins", False).status_code == 200

    assert _statuses(client, user, USER_BASE) == [403, 403, 403]


def test_revoking_admin_bins_read_is_403_for_that_role_only(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)

    assert put_action(client, root, "admin", "admin_bins", "read", False).status_code == 200

    assert _statuses(client, admin, ADMIN_BASE) == [403, 403, 403]
    assert call(client, admin, "GET", filters_url(ADMIN_BASE)).json() == FORBIDDEN
    assert _statuses(client, mid, ADMIN_BASE) == [200, 200, 200]


def test_user_cannot_call_admin_bins(client: TestClient, user: Tokens) -> None:
    assert _statuses(client, user, ADMIN_BASE) == [403, 403, 403]


@pytest.mark.parametrize("role", [RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_admin_roles_cannot_call_user_bins(
    client: TestClient, db_session: Session, root: Tokens, role: RoleCode
) -> None:
    tokens = root if role is RoleCode.SUPER_ADMIN else login_as(client, db_session, role)

    assert _statuses(client, tokens, USER_BASE) == [403, 403, 403]


@pytest.mark.parametrize("base", BASES)
def test_anonymous_is_401(client: TestClient, root: Tokens, base: str) -> None:
    assert _statuses(client, None, base) == [401, 401, 401]
