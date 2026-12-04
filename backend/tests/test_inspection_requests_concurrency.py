"""같은 수거함 점검 요청의 동시 등록(스토리 ⑦-2 AC-7 뒷부분, R6 수거함당 처리 중 1건).

실제 DB 연결 두 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). PZ001을 배정받은 서로 다른
사용자 둘이 B001에 동시에 요청한다. 먼저 온 요청이 수거함 행을 잠근 채 처리 중 요청을 조회하려는
순간 멈추고, 다른 요청이 같은 행의 잠금 읽기(SELECT … FOR UPDATE)에서 기다리는 것을 확인한 뒤
계속한다. 정확히 1건 201, 나머지 409이고 500이 없으며 처리 중 요청은 1건이다.
"""

import threading
from collections.abc import Iterator

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from app.core.db import get_sessionmaker
from app.core.kst import now_kst
from app.factory import create_app
from app.inspections import repository as inspections_repository
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.models import Member
from app.raw_data.models import RawBin, RawLoadFile, RawLoadIssue
from app.zones.models import MemberZone
from tests.auth_support import login, make_member
from tests.bin_support import REQUESTS_URL
from tests.concurrency_support import (
    delete_committed_members,
    in_thread,
    wait_for_blocked_locking_read,
)
from tests.permission_support import call, seed_all
from tests.result_support import load_real_master

FIRST, SECOND = "inspectrace01", "inspectrace02"


def _clear(engine: Engine) -> None:
    """커밋된 점검 요청·담당 구역·원본 데이터·회원을 지운다(외래 키 의존 역순)."""
    member_ids = select(Member.id).where(Member.login_id.in_([FIRST, SECOND]))
    with engine.begin() as connection:
        connection.execute(delete(InspectionRequestHistory))
        connection.execute(delete(InspectionRequest))
        connection.execute(delete(MemberZone).where(MemberZone.member_id.in_(member_ids)))
        for model in (RawLoadIssue, RawBin, RawLoadFile):
            connection.execute(delete(model))
    delete_committed_members(engine, [FIRST, SECOND])


@pytest.fixture
def two_users(engine: Engine) -> Iterator[None]:
    _clear(engine)
    with get_sessionmaker()() as db:
        seed_all(db)
        load_real_master(db)
        for login_id in (FIRST, SECOND):
            member = make_member(db, login_id)
            db.add(MemberZone(member_id=member.id, zone_id="PZ001", assigned_at=now_kst()))
        db.commit()
    yield
    _clear(engine)


@pytest.fixture
def real_app() -> FastAPI:
    # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.
    return create_app()


def test_concurrent_requests_on_same_bin_create_exactly_one(
    two_users: None, real_app: FastAPI, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    tokens = {login_id: login(TestClient(real_app), login_id) for login_id in (FIRST, SECOND)}
    original = inspections_repository.has_open_request
    calls: list[bool] = []
    guard = threading.Lock()
    waited: list[bool] = []

    def has_open_after_other_blocks(db: Session, bin_id: str) -> bool:
        # 먼저 수거함 행을 잠근 요청이 다른 요청의 잠금 대기를 확인한 뒤에 조회한다.
        with guard:
            first = not calls
            calls.append(True)
        if first:
            waited.append(wait_for_blocked_locking_read(engine))
        return original(db, bin_id)

    monkeypatch.setattr(inspections_repository, "has_open_request", has_open_after_other_blocks)

    def run(login_id: str) -> httpx.Response:
        body = {"bin_id": "B001", "reason": f"{login_id} 요청"}
        return call(TestClient(real_app), tokens[login_id], "POST", REQUESTS_URL, json=body)

    threads = [in_thread(lambda login_id=login_id: run(login_id)) for login_id in (FIRST, SECOND)]
    for thread, _ in threads:
        thread.start()
    for thread, _ in threads:
        thread.join(timeout=60)

    responses = []
    for _, result in threads:
        response = result.get("response")
        assert isinstance(response, httpx.Response), result  # 스레드 안 예외 없음
        responses.append(response)
    assert waited == [True]  # 실제로 겹쳤다(다른 요청이 잠금 읽기에서 기다림)
    assert sorted(response.status_code for response in responses) == [201, 409]
    [conflict] = [response for response in responses if response.status_code == 409]
    assert conflict.json()["code"] == "INSPECTION_REQUEST_OPEN"
    with get_sessionmaker()() as db:
        open_count = db.scalar(
            select(func.count()).where(
                InspectionRequest.bin_id == "B001",
                InspectionRequest.status.in_(["received", "reviewing"]),
            )
        )
        assert open_count == 1
        assert db.scalar(select(func.count()).select_from(InspectionRequestHistory)) == 1
