"""같은 점검 요청의 동시 상태 변경(스토리 ⑧-2 AC-6, B6 version 검사).

실제 DB 연결 두 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). 두 관리자가 같은 received
요청을 같은 version 1로 동시에 검토 중으로 바꾼다. 먼저 온 요청이 요청 행을 잠근(SELECT … FOR
UPDATE) 직후 멈추고, 다른 요청이 같은 행의 잠금 읽기에서 기다리는 것을 확인한 뒤 계속한다. 정확히
1건 200, 나머지는 500·`CONCURRENT_UPDATE`가 아니라 409 `INSPECTION_VERSION_CONFLICT`이고 그
`current`가 이긴 쪽이 커밋한 상태다. version은 정확히 1 오르고 상태 변경 이력은 1건이다.
"""

import threading
import uuid
from collections.abc import Iterator

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from app.core.db import get_sessionmaker
from app.core.ids import uuid7
from app.core.kst import now_kst
from app.factory import create_app
from app.inspections import admin_repository
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.constants import RoleCode
from app.raw_data.models import RawBin, RawLoadFile, RawLoadIssue
from tests.admin_request_support import status_url
from tests.auth_support import login, make_member
from tests.concurrency_support import (
    delete_committed_members,
    in_thread,
    wait_for_blocked_locking_read,
)
from tests.permission_support import call, seed_all
from tests.result_support import load_real_master

REQUESTER, FIRST, SECOND = "statusrace00", "statusrace01", "statusrace02"
LOGIN_IDS = [REQUESTER, FIRST, SECOND]


def _clear(engine: Engine) -> None:
    """커밋된 점검 요청·원본 데이터·회원을 지운다(외래 키 의존 역순)."""
    with engine.begin() as connection:
        connection.execute(delete(InspectionRequestHistory))
        connection.execute(delete(InspectionRequest))
        for model in (RawLoadIssue, RawBin, RawLoadFile):
            connection.execute(delete(model))
    delete_committed_members(engine, LOGIN_IDS)


@pytest.fixture
def request_id(engine: Engine) -> Iterator[uuid.UUID]:
    _clear(engine)
    with get_sessionmaker()() as db:
        seed_all(db)
        load_real_master(db)
        requester = make_member(db, REQUESTER)
        make_member(db, FIRST, role=RoleCode.SUPER_ADMIN)
        make_member(db, SECOND, role=RoleCode.MIDDLE_ADMIN)
        now = now_kst()
        request = InspectionRequest(
            id=uuid7(),
            bin_id="B001",
            zone_id=db.scalar(select(RawBin.zone_id).where(RawBin.bin_id == "B001")),
            requester_member_id=requester.id,
            reason="가득 찼습니다.",
            status="received",
            version=1,
            created_at=now,
            updated_at=now,
        )
        db.add(request)
        db.flush()
        db.add(
            InspectionRequestHistory(
                request_id=request.id,
                actor_member_id=requester.id,
                action="CREATE",
                to_status="received",
                reason=request.reason,
                version=1,
                created_at=now,
            )
        )
        db.commit()
        request_id = request.id
    yield request_id
    _clear(engine)


@pytest.fixture
def real_app() -> FastAPI:
    # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.
    return create_app()


def test_concurrent_status_changes_with_same_version_apply_exactly_one(
    request_id: uuid.UUID, real_app: FastAPI, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    tokens = {
        login_id: login(TestClient(real_app), login_id, admin=True) for login_id in (FIRST, SECOND)
    }
    original = admin_repository.lock_request
    calls: list[bool] = []
    guard = threading.Lock()
    waited: list[bool] = []

    def lock_then_wait_for_other(db: Session, rid: uuid.UUID) -> InspectionRequest | None:
        # 먼저 요청 행을 잠근 쪽이 다른 요청의 잠금 대기를 확인한 뒤에 판정·쓰기를 계속한다.
        row = original(db, rid)
        with guard:
            first = not calls
            calls.append(True)
        if first:
            waited.append(wait_for_blocked_locking_read(engine))
        return row

    monkeypatch.setattr(admin_repository, "lock_request", lock_then_wait_for_other)

    def run(login_id: str) -> httpx.Response:
        body = {"status": "reviewing", "version": 1}
        return call(
            TestClient(real_app), tokens[login_id], "PUT", status_url(request_id), json=body
        )

    threads = [in_thread(lambda login_id=login_id: run(login_id)) for login_id in (FIRST, SECOND)]
    for thread, _ in threads:
        thread.start()
    for thread, _ in threads:
        thread.join(timeout=60)

    responses: dict[str, httpx.Response] = {}
    for login_id, (_, result) in zip((FIRST, SECOND), threads, strict=True):
        response = result.get("response")
        assert isinstance(response, httpx.Response), result  # 스레드 안 예외 없음
        responses[login_id] = response
    assert waited == [True]  # 실제로 겹쳤다(다른 요청이 잠금 읽기에서 기다림)
    assert sorted(response.status_code for response in responses.values()) == [200, 409]
    [(winner, won)] = [(k, r) for k, r in responses.items() if r.status_code == 200]
    [lost] = [r for r in responses.values() if r.status_code == 409]
    body = lost.json()
    assert body["code"] == "INSPECTION_VERSION_CONFLICT"
    current = body["current"]
    assert (current["status"], current["version"]) == ("reviewing", 2)
    assert current["processed_by"]["login_id"] == winner
    assert current["processed_at"] == won.json()["processed_at"]
    assert current["updated_at"] == won.json()["updated_at"]
    assert won.json()["version"] == 2

    with get_sessionmaker()() as db:
        row = db.get(InspectionRequest, request_id)
        assert row is not None
        assert (row.status, row.version) == ("reviewing", 2)
        changes = db.scalar(
            select(func.count()).where(
                InspectionRequestHistory.request_id == request_id,
                InspectionRequestHistory.action == "STATUS_CHANGE",
            )
        )
        assert changes == 1
