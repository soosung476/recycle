"""같은 권한 칸을 동시에 처음 부여할 때(R-8: 고유 제약 + `retry_on_conflict`).

실제 DB 연결 두 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). A가 잠금 읽기(행 없음 ->
틈 잠금)를 마치고 INSERT 직전에 멈춘 사이 B가 같은 칸을 넣으려다 A의 잠금에서 기다리게 만든 뒤
A를 계속한다. 둘 중 하나는 교착·고유 제약 위반으로 롤백되고 다시 해서, 먼저 커밋된 값과 같으므로
변경 없이 끝난다. 결과: 두 요청 모두 200, 행 1개, 이력 1건.
"""

import threading
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select

from app.core.db import get_sessionmaker
from app.factory import create_app
from app.members.constants import RoleCode
from app.permissions import repository as permissions_repository
from app.permissions.models import Menu, PermissionHistory, RoleMenuAction
from tests.auth_support import login, make_member
from tests.concurrency_support import (
    delete_committed_members,
    in_thread,
    wait_for_blocked_statement,
)
from tests.permission_support import put_action, seed_all

ROOT_LOGIN_ID = "permrace01"


@pytest.fixture
def committed_root(engine: Engine) -> Iterator[None]:
    delete_committed_members(engine, [ROOT_LOGIN_ID])
    with get_sessionmaker()() as db:
        seed_all(db)
        make_member(db, ROOT_LOGIN_ID, role=RoleCode.SUPER_ADMIN)
    yield
    delete_committed_members(engine, [ROOT_LOGIN_ID])


def _committed_cell(engine: Engine) -> tuple[int, int]:
    """(관리자 역할 admin_members delete 실행권 행 수, 권한 이력 수)."""
    with engine.connect() as connection:
        menu_id = select(Menu.id).where(Menu.key == "admin_members")
        rows = connection.execute(
            select(func.count())
            .select_from(RoleMenuAction)
            .where(RoleMenuAction.menu_id.in_(menu_id), RoleMenuAction.action == "delete")
        ).scalar()
        history = connection.execute(select(func.count()).select_from(PermissionHistory)).scalar()
    return int(rows or 0), int(history or 0)


def test_concurrent_first_grant_of_same_cell(
    engine: Engine, committed_root: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app()  # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.
    tokens = login(TestClient(app), ROOT_LOGIN_ID, admin=True)
    rows_before, _ = _committed_cell(engine)
    assert rows_before == 1  # 기본 권한에서 회원 삭제는 최고관리자만 가진다

    add_history = permissions_repository.add_history
    paused = threading.Event()
    saw_waiter: list[bool] = []

    def pause_first(db: Any, history: Any) -> Any:
        if not paused.is_set():
            paused.set()
            # A: 잠금 읽기를 마친 상태. B가 같은 칸에서 기다리기 시작할 때까지 멈춘다.
            saw_waiter.append(wait_for_blocked_statement(engine, "%role_menu_action%"))
        return add_history(db, history)

    monkeypatch.setattr(permissions_repository, "add_history", pause_first)

    def grant() -> httpx.Response:
        return put_action(TestClient(app), tokens, "admin", "admin_members", "delete", True)

    first, first_result = in_thread(grant)
    first.start()
    assert paused.wait(timeout=30)
    second, second_result = in_thread(grant)
    second.start()
    first.join(timeout=60)
    second.join(timeout=60)

    assert saw_waiter == [True]  # B가 실제로 A의 잠금을 기다렸다
    responses = [first_result.get("response"), second_result.get("response")]
    assert "error" not in first_result and "error" not in second_result
    assert all(isinstance(r, httpx.Response) and r.status_code == 200 for r in responses), [
        (r.status_code, r.text) for r in responses if isinstance(r, httpx.Response)
    ]
    changed = sorted(r.json()["changed"] for r in responses if isinstance(r, httpx.Response))
    assert changed == [False, True]
    rows, history = _committed_cell(engine)
    assert (rows, history) == (rows_before + 1, 1)
