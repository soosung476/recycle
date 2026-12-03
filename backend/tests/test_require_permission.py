"""`require_permission` 공통 의존성과 관리자 라우터 차단(스토리 ③ AC-4·AC-5).

테스트용 라우트를 앱에 붙여 실제 인증 의존성·DB와 함께 검사한다. 권한 변경은 실제 API(최고관리자)
로 하고, 같은 로그인 세션(같은 토큰)의 다음 요청에 반영되는지 본다(캐시 없음, K10).
"""

from typing import Annotated, Any

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_menu_access, require_permission
from tests.auth_support import (
    INVALID_CREDENTIALS,
    FakeClock,
    Tokens,
    login,
    login_response,
    make_member,
    send,
)
from tests.permission_support import (
    ADMIN_MENUS,
    ADMIN_PERMISSIONS,
    FORBIDDEN,
    call,
    login_as,
    patch_menu,
    put_access,
    put_action,
)

UPDATE_URL = "/test/members/update"
READ_URL = "/test/members/read"
ACCESS_URL = "/test/members/access"


def _probe_router() -> APIRouter:
    router = APIRouter(prefix="/test/members")

    @router.put("/update")
    def update_member(
        member: Annotated[Member, Depends(require_permission("admin_members", "update"))],
    ) -> dict[str, str]:
        return {"login_id": member.login_id}

    @router.get(
        "/read", dependencies=[Depends(require_permission(MenuKey.ADMIN_MEMBERS, Action.READ))]
    )
    def read_member() -> dict[str, str]:
        return {"ok": "read"}

    @router.get("/access", dependencies=[Depends(require_menu_access(MenuKey.ADMIN_MEMBERS))])
    def access_member() -> dict[str, str]:
        return {"ok": "access"}

    return router


@pytest.fixture
def probe(app: FastAPI) -> FastAPI:
    app.include_router(_probe_router())
    return app


def _status(client: TestClient, tokens: Tokens | None) -> tuple[int, int, int]:
    update = call(client, tokens, "PUT", UPDATE_URL).status_code
    read = call(client, tokens, "GET", READ_URL).status_code
    access = call(client, tokens, "GET", ACCESS_URL).status_code
    return update, read, access


# ---- AC-4 ----


def test_update_route_follows_permission_changes_without_relogin(
    probe: FastAPI, client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)

    allowed = call(client, mid, "PUT", UPDATE_URL)
    assert allowed.status_code == 200 and allowed.json() == {"login_id": "mid01"}
    assert _status(client, mid) == (200, 200, 200)

    # update 실행권만 회수: 수정 403, 같은 메뉴 조회·접근은 그대로
    assert (
        put_action(client, root, "mid_admin", "admin_members", "update", False).status_code == 200
    )
    denied = call(client, mid, "PUT", UPDATE_URL)
    assert denied.status_code == 403 and denied.json() == FORBIDDEN
    assert _status(client, mid) == (403, 200, 200)

    # 메뉴 접근권 회수: 조회도 403(실행권 행이 남아 있어도)
    assert put_action(client, root, "mid_admin", "admin_members", "update", True).status_code == 200
    assert put_access(client, root, "mid_admin", "admin_members", False).status_code == 200
    assert _status(client, mid) == (403, 403, 403)

    assert put_access(client, root, "mid_admin", "admin_members", True).status_code == 200
    assert _status(client, mid) == (200, 200, 200)


@pytest.mark.parametrize("menu_key", ["admin_members", "admin_system"])
def test_deactivated_menu_or_parent_blocks_until_reactivated(
    probe: FastAPI,
    client: TestClient,
    db_session: Session,
    seeded: None,
    clock: FakeClock,
    menu_key: str,
) -> None:
    root = login_as(client, db_session, RoleCode.SUPER_ADMIN)
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)

    assert patch_menu(client, root, menu_key, is_active=False).status_code == 200
    assert _status(client, mid) == (403, 403, 403)
    assert _status(client, root) == (403, 403, 403)  # 최고관리자도 같다

    assert patch_menu(client, root, menu_key, is_active=True).status_code == 200
    assert _status(client, mid) == (200, 200, 200)


def test_unauthenticated_is_401(probe: FastAPI, client: TestClient, seeded: None) -> None:
    for method, url in (("PUT", UPDATE_URL), ("GET", READ_URL), ("GET", ACCESS_URL)):
        response = call(client, None, method, url)
        assert response.status_code == 401, url
        assert response.json()["code"] == "UNAUTHORIZED"


def test_role_without_grant_or_from_other_area_is_403(
    probe: FastAPI, client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)
    user = login_as(client, db_session, RoleCode.USER)

    assert _status(client, admin) == (200, 200, 200)  # 일반 관리자도 기본으로 update를 가진다
    assert _status(client, user) == (403, 403, 403)  # 사용자 역할은 관리자 메뉴가 없다


def test_missing_menu_row_is_403(
    probe: FastAPI, client: TestClient, db_session: Session, roles: None, clock: FakeClock
) -> None:
    """메뉴 시드 전(메뉴 행 없음)에는 누구도 통과하지 못한다."""
    make_member(db_session, "root01", role=RoleCode.SUPER_ADMIN)
    tokens = login(client, "root01", admin=True)

    assert _status(client, tokens) == (403, 403, 403)


@pytest.mark.parametrize(
    ("menu_key", "action"),
    [("no_such_menu", None), ("admin_members", "apply"), ("dashboard", "fly")],
)
def test_require_permission_rejects_unknown_menu_or_action_at_definition(
    menu_key: str, action: Any
) -> None:
    with pytest.raises(ValueError):
        require_permission(menu_key, action)


# ---- AC-5: /api/v1/admin/* 보호 API는 관리자 3역할만 ----


def _admin_operations(app: FastAPI) -> list[tuple[str, str]]:
    operations: list[tuple[str, str]] = []
    for path, item in app.openapi()["paths"].items():
        if not path.startswith("/api/v1/admin/"):
            continue
        for method in item:
            operations.append((method.upper(), path))
    return operations


def test_user_role_gets_403_on_every_protected_admin_api(
    app: FastAPI, client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    user = login_as(client, db_session, RoleCode.USER)
    checked: list[tuple[str, str]] = []

    for method, path in _admin_operations(app):
        if path == "/api/v1/admin/auth/login":
            continue
        kwargs: dict[str, Any] = {} if method == "GET" else {"json": {}}
        response = call(client, user, method, path, **kwargs)
        assert response.status_code == 403, (method, path, response.text)
        assert response.json() == FORBIDDEN, (method, path)
        checked.append((method, path))

    assert {
        ("GET", ADMIN_MENUS),
        ("GET", f"{ADMIN_PERMISSIONS}/roles"),
        ("GET", f"{ADMIN_PERMISSIONS}/roles/{{role}}"),
        ("PUT", f"{ADMIN_PERMISSIONS}/roles/{{role}}/menus/{{menu_key}}/access"),
        ("POST", f"{ADMIN_PERMISSIONS}/delegations/search"),
        ("POST", f"{ADMIN_PERMISSIONS}/history/search"),
    } <= set(checked)


def test_user_role_gets_403_on_real_admin_urls(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    user = login_as(client, db_session, RoleCode.USER)

    for method, url, body in (
        ("GET", ADMIN_MENUS, None),
        ("GET", f"{ADMIN_PERMISSIONS}/roles", None),
        ("GET", f"{ADMIN_PERMISSIONS}/roles/user", None),
        ("PUT", f"{ADMIN_PERMISSIONS}/roles/user/menus/dashboard/access", {"granted": False}),
        ("PATCH", f"{ADMIN_MENUS}/dashboard", {"is_active": False}),
    ):
        response = call(client, user, method, url, json=body)
        assert (response.status_code, response.json()) == (403, FORBIDDEN), url


def test_admin_login_is_not_blocked_by_the_admin_guard(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    user = login_as(client, db_session, RoleCode.USER)
    login_as(client, db_session, RoleCode.ADMIN)

    # 사용자 쿠키를 가진 채 관리자 로그인을 불러도 403이 아니라 로그인 규칙대로 처리된다.
    admin_login = send(
        client,
        "POST",
        "/api/v1/admin/auth/login",
        cookies=user.cookies(),
        json={"login_id": "admin01", "password": "correct horse battery"},
    )
    assert admin_login.status_code == 200
    assert admin_login.json()["user"]["role"] == "admin"
    # 사용자 계정은 관리자 로그인에서 여전히 401(로그인 영역 분리, 403 아님)
    rejected = login_response(client, "user01", admin=True)
    assert (rejected.status_code, rejected.json()) == (401, INVALID_CREDENTIALS)


def test_admin_roles_pass_the_guard(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock
) -> None:
    for role in (RoleCode.SUPER_ADMIN, RoleCode.MIDDLE_ADMIN, RoleCode.ADMIN):
        tokens = login_as(client, db_session, role)
        response = call(client, tokens, "GET", f"{ADMIN_PERMISSIONS}/roles")
        assert response.status_code == 200, role
