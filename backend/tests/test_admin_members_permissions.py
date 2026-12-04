"""회원 관리 API의 기능 실행권(스토리 ④ AC-2): 기능별 403, `user` 403, 미인증 401, 기본 삭제권."""

from collections.abc import Callable
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from tests.admin_member_support import (
    MEMBERS,
    SEARCH,
    create_body,
    delete,
    detail,
    history,
    history_url,
    issue_temporary_password,
    member_url,
    patch,
    put_role,
    put_status,
    search,
    target,
)
from tests.auth_support import Tokens, send
from tests.permission_support import FORBIDDEN, call, login_as, put_action

UNAUTHORIZED = {"code": "UNAUTHORIZED", "message": "로그인이 필요합니다."}

# (API 이름, 필요한 기능, 호출) — 호출마다 새 대상 회원을 만들어 서로 영향을 주지 않는다.
Caller = Callable[[TestClient, Session, Tokens, str], httpx.Response]


def _new_target(db: Session, name: str) -> Any:
    return target(db, name, email=f"{name}@example.com").id


API_CALLS: list[tuple[str, str, Caller]] = [
    ("search", "read", lambda c, db, t, n: search(c, t)),
    ("detail", "read", lambda c, db, t, n: detail(c, t, _new_target(db, n))),
    ("history", "read", lambda c, db, t, n: history(c, t, _new_target(db, n))),
    (
        "create",
        "create",
        lambda c, db, t, n: call(
            c, t, "POST", MEMBERS, json=create_body(login_id=n, email=f"{n}@example.com")
        ),
    ),
    ("update", "update", lambda c, db, t, n: patch(c, t, _new_target(db, n), display_name="새")),
    ("role", "update", lambda c, db, t, n: put_role(c, t, _new_target(db, n), "admin")),
    (
        "temporary_password",
        "update",
        lambda c, db, t, n: issue_temporary_password(c, t, _new_target(db, n)),
    ),
    ("status", "status", lambda c, db, t, n: put_status(c, t, _new_target(db, n), "inactive")),
    ("delete", "delete", lambda c, db, t, n: delete(c, t, _new_target(db, n))),
]


def _call_all(client: TestClient, db: Session, tokens: Tokens) -> dict[str, httpx.Response]:
    return {
        name: caller(client, db, tokens, f"tgt{index:02d}")
        for index, (name, _, caller) in enumerate(API_CALLS)
    }


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def mid(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    """중간관리자. 기본 시드에 없는 삭제권을 최고관리자가 줘서 다섯 기능을 모두 가진 상태."""
    granted = put_action(client, root, "mid_admin", "admin_members", "delete", True)
    assert granted.status_code == 200, granted.text
    return login_as(client, db_session, RoleCode.MIDDLE_ADMIN)


def test_mid_admin_with_every_action_can_call_every_api(
    client: TestClient, db_session: Session, mid: Tokens
) -> None:
    responses = _call_all(client, db_session, mid)

    assert {name: r.status_code for name, r in responses.items()} == {
        "search": 200,
        "detail": 200,
        "history": 200,
        "create": 201,
        "update": 200,
        "role": 200,
        "temporary_password": 200,
        "status": 200,
        "delete": 204,
    }


@pytest.mark.parametrize("revoked", ["read", "create", "update", "status", "delete"])
def test_revoking_one_action_blocks_only_its_apis(
    client: TestClient, db_session: Session, root: Tokens, mid: Tokens, revoked: str
) -> None:
    revoke = put_action(client, root, "mid_admin", "admin_members", revoked, False)
    assert revoke.status_code == 200 and revoke.json()["changed"] is True

    responses = _call_all(client, db_session, mid)

    for name, action, _ in API_CALLS:
        response = responses[name]
        if action == revoked:
            assert response.status_code == 403, (name, response.text)
            assert response.json() == FORBIDDEN
        else:
            assert response.status_code in {200, 201, 204}, (name, response.text)


def test_revoking_menu_access_blocks_every_api(
    client: TestClient, db_session: Session, root: Tokens, mid: Tokens
) -> None:
    revoke = call(
        client,
        root,
        "PUT",
        "/api/v1/admin/permissions/roles/mid_admin/menus/admin_members/access",
        json={"granted": False},
    )
    assert revoke.status_code == 200

    responses = _call_all(client, db_session, mid)

    assert {r.status_code for r in responses.values()} == {403}


@pytest.mark.parametrize("role", [RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN])
def test_default_seed_denies_delete_to_mid_and_admin(
    client: TestClient, db_session: Session, seeded: None, role: RoleCode
) -> None:
    tokens = login_as(client, db_session, role)
    victim = target(db_session, "victim01")

    response = delete(client, tokens, victim.id)

    assert response.status_code == 403
    assert response.json() == FORBIDDEN
    assert detail(client, tokens, victim.id).status_code == 200  # 지워지지 않았다


def test_super_admin_has_every_action_by_default(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    responses = _call_all(client, db_session, root)

    assert all(r.status_code in {200, 201, 204} for r in responses.values()), {
        name: r.text for name, r in responses.items()
    }


def test_user_role_gets_403_on_every_member_api(
    client: TestClient, db_session: Session, seeded: None
) -> None:
    tokens = login_as(client, db_session, RoleCode.USER)

    responses = _call_all(client, db_session, tokens)

    assert {name: r.status_code for name, r in responses.items()} == {
        name: 403 for name, _, _ in API_CALLS
    }


def test_unauthenticated_requests_get_401(
    client: TestClient, db_session: Session, seeded: None
) -> None:
    member_id = target(db_session, "anon01").id
    requests = [
        ("POST", SEARCH, {"page": 1, "size": 20}),
        ("POST", MEMBERS, create_body()),
        ("GET", member_url(member_id), None),
        ("PATCH", member_url(member_id), {"display_name": "x"}),
        ("PUT", f"{member_url(member_id)}/status", {"status": "inactive"}),
        ("PUT", f"{member_url(member_id)}/role", {"role": "admin"}),
        ("DELETE", member_url(member_id), None),
        ("POST", f"{member_url(member_id)}/temporary-password", None),
        ("POST", history_url(member_id), {"page": 1, "size": 20}),
    ]

    for method, url, body in requests:
        response = send(client, method, url, json=body) if body else send(client, method, url)
        assert response.status_code == 401, (method, url, response.text)
        assert response.json() == UNAUTHORIZED
