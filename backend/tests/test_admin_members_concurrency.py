"""마지막 활성 최고관리자 보호의 동시성(스토리 ④ AC-7 뒷부분, R-8).

실제 DB 연결 두 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). 활성 최고관리자 2명이 서로를
비활성화하는 두 요청을 겹쳐 보낸다. 먼저 온 요청 A가 최고관리자 역할 행과 대상 회원 행을 잠그고
활성 최고관리자 수(2)를 센 직후에 멈추고, 그사이 요청 B가 같은 역할 행 잠금(SELECT … FOR UPDATE)에서
기다리기 시작한 것을 확인한 뒤 A를 계속한다. 역할 행 잠금이 없다면 B도 A가 커밋하기 전에 2를 세어
둘 다 비활성화하므로 활성 최고관리자가 0명이 된다.

1. 실제 규칙: 동급 대상은 403이므로 둘 다 403(또는 409)이고 500은 없으며, 활성 최고관리자가 남는다.
2. 잠금만 따로 보기: 동급 대상 검사(403)를 꺼서 두 요청이 실제로 비활성화를 시도하게 해도, B는 A가
   커밋한 결과를 보고 409 `LAST_SUPER_ADMIN`을 받아 활성 최고관리자가 정확히 1명 남는다.
"""

import threading
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select

from app.admin_members import service as admin_members_service
from app.core.db import get_sessionmaker
from app.factory import create_app
from app.members import repository as members_repository
from app.members.constants import RoleCode
from app.members.models import Member, Role
from tests.admin_member_support import put_status
from tests.auth_support import Tokens, login, make_member
from tests.concurrency_support import (
    delete_committed_members,
    in_thread,
    wait_for_blocked_locking_read,
)
from tests.permission_support import seed_all

FIRST, SECOND = "sarace01", "sarace02"


@pytest.fixture
def two_super_admins(engine: Engine) -> Iterator[dict[str, Any]]:
    delete_committed_members(engine, [FIRST, SECOND])
    with get_sessionmaker()() as db:
        seed_all(db)
        ids = {
            login_id: make_member(
                db, login_id, role=RoleCode.SUPER_ADMIN, email=f"{login_id}@example.com"
            ).id
            for login_id in (FIRST, SECOND)
        }
    yield ids
    delete_committed_members(engine, [FIRST, SECOND])


def _active_super_admins(engine: Engine) -> int:
    with engine.connect() as connection:
        query = (
            select(func.count())
            .select_from(Member)
            .join(Role, Member.role_id == Role.id)
            .where(
                Role.code == RoleCode.SUPER_ADMIN.value,
                Member.is_active.is_(True),
                Member.deleted_at.is_(None),
            )
        )
        return int(connection.execute(query).scalar() or 0)


def _race(
    engine: Engine,
    app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    ids: dict[str, Any],
) -> tuple[list[httpx.Response], list[bool]]:
    """A(FIRST가 SECOND 비활성화)를 수를 센 직후 멈추고 B(SECOND가 FIRST 비활성화)가 잠금을
    기다리는 것을 확인한 뒤 계속한다. (응답 [A, B], B가 기다렸는지)."""
    tokens: dict[str, Tokens] = {
        login_id: login(TestClient(app), login_id, admin=True) for login_id in (FIRST, SECOND)
    }
    original = members_repository.count_active_super_admins
    paused = threading.Event()
    saw_waiter: list[bool] = []

    def pause_first(db: Any) -> int:
        count = original(db)
        if not paused.is_set():
            paused.set()
            # A: 역할 행·대상 회원 행을 잠그고 수를 센 상태. B가 잠금을 기다릴 때까지 멈춘다.
            saw_waiter.append(wait_for_blocked_locking_read(engine))
        return count

    monkeypatch.setattr(members_repository, "count_active_super_admins", pause_first)

    def deactivate(actor: str, victim: str) -> httpx.Response:
        return put_status(TestClient(app), tokens[actor], ids[victim], "inactive")

    first, first_result = in_thread(lambda: deactivate(FIRST, SECOND))
    first.start()
    assert paused.wait(timeout=30)
    second, second_result = in_thread(lambda: deactivate(SECOND, FIRST))
    second.start()
    first.join(timeout=60)
    second.join(timeout=60)

    responses: list[httpx.Response] = []
    for result in (first_result, second_result):
        response = result.get("response")
        assert isinstance(response, httpx.Response), result  # 스레드 안 예외 없음
        responses.append(response)
    return responses, saw_waiter


def test_concurrent_cross_deactivation_keeps_a_super_admin(
    engine: Engine, two_super_admins: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app()  # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.

    responses, saw_waiter = _race(engine, app, monkeypatch, two_super_admins)

    assert saw_waiter == [True]  # B가 실제로 A의 잠금을 기다렸다
    statuses = [r.status_code for r in responses]
    assert set(statuses) <= {403, 409}, [r.text for r in responses]
    assert 500 not in statuses
    assert _active_super_admins(engine) == 2


def test_lock_serializes_super_admin_count_check(
    engine: Engine, two_super_admins: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    # 마지막 최고관리자 규칙과 잠금만 보도록 동급 대상 검사(403)를 끈다.
    monkeypatch.setattr(admin_members_service, "_check_manageable", lambda actor, target: None)
    app = create_app()

    responses, saw_waiter = _race(engine, app, monkeypatch, two_super_admins)

    assert saw_waiter == [True]
    first, second = responses
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "inactive"
    assert second.status_code == 409, second.text
    assert second.json()["code"] == "LAST_SUPER_ADMIN"
    assert _active_super_admins(engine) == 1
