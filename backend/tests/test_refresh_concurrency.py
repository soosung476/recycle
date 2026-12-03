"""같은 리프레시 토큰의 동시 갱신(R-7·AC-9)과 잠금 충돌 재시도.

동시 갱신은 실제 DB 연결 두 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). 앞선 요청이 잠금을
쥔 채 멈춘 사이 뒤 요청이 같은 토큰으로 갱신하면, 뒤 요청은 앞 요청이 끝날 때까지 기다렸다가 '이미
사용한 토큰'으로 판정되어 401·쿠키 삭제·묶음 폐기로 끝나야 한다(교착 1213·500이 아니라).
"""

from collections.abc import Callable, Iterator
from typing import Any

import httpx
import pymysql
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.auth import repository
from app.auth import service as auth_service
from app.auth.constants import LoginPortal
from app.auth.models import RefreshToken, RefreshTokenFamily
from app.auth.tokens import hash_refresh_token
from app.core.db import get_sessionmaker
from app.core.kst import now_kst
from app.factory import create_app
from app.members.models import Member
from app.members.service import seed_roles
from tests.auth_support import (
    PASSWORD,
    FakeClock,
    login,
    make_member,
    send,
    set_cookies,
    tokens_from,
)
from tests.concurrency_support import (
    PausingTokenSource,
    delete_committed_members,
    in_thread,
    wait_for_blocked_locking_read,
)

REFRESH = "/api/v1/auth/refresh"
ME = "/api/v1/auth/me"
RACE_LOGIN_ID = "racer01"
# SHA-256 해시가 고유 인덱스에서 바로 이웃하도록 고른 토큰 값(HELD 'ffff0d…', NEXT 'fffe07…').
# 회전으로 만든 NEXT를 INSERT할 때 고유 인덱스 중복 검사가 다음 키(HELD)에 공유 잠금을 요청하므로,
# 뒤 요청이 HELD 토큰 행을 기다리고 있으면 교착(1213)이 나던 조건을 매번 재현한다.
HELD_TOKEN = "race-held-187427"
NEXT_TOKEN = "race-next-76659"


@pytest.fixture
def race_member(engine: Engine) -> Iterator[None]:
    delete_committed_members(engine, [RACE_LOGIN_ID])
    with get_sessionmaker()() as db:
        seed_roles(db)
        db.commit()
        make_member(db, RACE_LOGIN_ID)
    yield
    delete_committed_members(engine, [RACE_LOGIN_ID])


def test_concurrent_refresh_of_same_token_rotates_once_and_revokes_family(
    engine: Engine, race_member: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert hash_refresh_token(NEXT_TOKEN) < hash_refresh_token(HELD_TOKEN)
    # 로그인이 HELD를, 앞선 갱신(두 번째 호출)이 NEXT를 받는다. 앞선 갱신은 뒤 요청이 잠금 읽기에서
    # 기다리기 시작할 때까지 행을 잠근 채 멈춘다.
    source = PausingTokenSource(
        [HELD_TOKEN, NEXT_TOKEN],
        pause_on=2,
        resume_when=lambda: wait_for_blocked_locking_read(engine),
    )
    monkeypatch.setattr(auth_service, "new_refresh_token", source)
    rotate = auth_service._rotate
    rotations: list[str] = []

    def counting_rotate(*args: Any, **kwargs: Any) -> Any:
        rotations.append("call")
        return rotate(*args, **kwargs)

    monkeypatch.setattr(auth_service, "_rotate", counting_rotate)
    app = create_app()  # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.
    tokens = login(TestClient(app), RACE_LOGIN_ID)
    assert tokens.refresh == HELD_TOKEN

    def refresh() -> httpx.Response:
        return send(TestClient(app), "POST", REFRESH, cookies={"refresh_token": HELD_TOKEN})

    first, first_result = in_thread(refresh)
    second, second_result = in_thread(refresh)
    first.start()
    assert source.paused.wait(timeout=10)  # 앞 요청이 행을 잠근 채 멈춤
    second.start()
    first.join(timeout=60)
    second.join(timeout=60)

    assert "error" not in first_result and "error" not in second_result
    assert source.resumed_after_wait  # 뒤 요청이 실제로 잠금을 기다렸다
    assert len(rotations) == 2  # 잠금 충돌 재시도 없이 요청마다 한 번에 끝났다
    rotated = first_result["response"]
    rejected = second_result["response"]
    assert isinstance(rotated, httpx.Response) and isinstance(rejected, httpx.Response)
    assert rotated.status_code == 200, rotated.text
    assert rejected.status_code == 401, rejected.text
    assert rejected.json() == {"code": "UNAUTHORIZED", "message": "로그인이 필요합니다."}
    cleared = set_cookies(rejected)
    assert cleared["access_token"].attrs["max-age"] == "0"
    assert cleared["refresh_token"].attrs["max-age"] == "0"

    # 뒤 요청이 재사용으로 판정되어 묶음 전체(회전으로 만든 새 토큰 포함)가 폐기되었다.
    renewed = tokens_from(rotated)
    assert renewed.refresh == NEXT_TOKEN
    with Session(engine) as db:
        rows = db.scalars(
            select(RefreshToken)
            .join(RefreshTokenFamily, RefreshToken.family_id == RefreshTokenFamily.id)
            .join(Member, RefreshTokenFamily.member_id == Member.id)
            .where(Member.login_id == RACE_LOGIN_ID)
        ).all()
        family_ids = {row.family_id for row in rows}
        assert len(family_ids) == 1
        family = db.get(RefreshTokenFamily, family_ids.pop())
        assert family is not None and family.revoked_at is not None
        by_hash = {row.token_hash: row for row in rows}
    assert set(by_hash) == {hash_refresh_token(HELD_TOKEN), hash_refresh_token(NEXT_TOKEN)}
    assert by_hash[hash_refresh_token(HELD_TOKEN)].used_at is not None
    assert all(row.revoked_at is not None for row in by_hash.values())
    me = send(TestClient(app), "GET", ME, cookies={"access_token": renewed.access})
    assert me.status_code == 401
    assert send(TestClient(app), "POST", REFRESH, cookies=renewed.cookies()).status_code == 401


# ---- 잠금 충돌(교착·잠금 대기 초과)은 처음부터 다시 한다 ----


def _db_error(code: int) -> OperationalError:
    return OperationalError("SELECT … FOR UPDATE", {}, pymysql.err.OperationalError(code, "x"))


def _failing_get_family(monkeypatch: pytest.MonkeyPatch, codes: list[int]) -> Callable[[], int]:
    """`get_family`이 처음 몇 번 `codes`의 DB 오류를 내게 한다. 부른 횟수를 돌려주는 함수를 준다."""
    original = repository.get_family
    calls = 0

    def flaky(*args: object, **kwargs: object) -> RefreshTokenFamily | None:
        nonlocal calls
        calls += 1
        if calls <= len(codes):
            raise _db_error(codes[calls - 1])
        return original(*args, **kwargs)

    monkeypatch.setattr(repository, "get_family", flaky)
    return lambda: calls


def _login_refresh_token(db: Session) -> str:
    outcome = auth_service.login(
        db,
        login_id="alice01",
        password=PASSWORD,
        portal=LoginPortal.USER,
        ip_address=None,
        now=now_kst(),
    )
    return outcome.tokens.refresh_token


@pytest.mark.parametrize("code", [1213, 1205, 1020])
def test_refresh_retries_after_lock_conflict(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
    code: int,
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    calls = _failing_get_family(monkeypatch, [code])

    response = send(client, "POST", REFRESH, cookies=tokens.cookies(access=False))

    assert response.status_code == 200
    assert calls() == 2
    assert send(client, "GET", ME, cookies=tokens_from(response).cookies()).status_code == 200


def test_reused_token_found_on_retry_still_revokes_family(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    make_member(db_session, "alice01")
    first = login(client, "alice01")
    second = tokens_from(send(client, "POST", REFRESH, cookies=first.cookies(access=False)))
    calls = _failing_get_family(monkeypatch, [1213])

    response = send(client, "POST", REFRESH, cookies=first.cookies(access=False))

    assert response.status_code == 401 and calls() == 2
    assert send(client, "GET", ME, cookies=second.cookies()).status_code == 401


def test_refresh_gives_up_after_repeated_lock_conflicts(
    db_session: Session, roles: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    make_member(db_session, "alice01")
    refresh_token = _login_refresh_token(db_session)
    calls = _failing_get_family(monkeypatch, [1213] * auth_service.REFRESH_ATTEMPTS)

    with pytest.raises(OperationalError):
        auth_service.refresh(db_session, refresh_token=refresh_token, now=now_kst())
    assert calls() == auth_service.REFRESH_ATTEMPTS


def test_refresh_does_not_retry_other_db_errors(
    db_session: Session, roles: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    make_member(db_session, "alice01")
    refresh_token = _login_refresh_token(db_session)
    # 연결 끊김(2013): 커밋됐는지 알 수 없으므로 다시 하지 않는다.
    calls = _failing_get_family(monkeypatch, [2013])

    with pytest.raises(OperationalError):
        auth_service.refresh(db_session, refresh_token=refresh_token, now=now_kst())
    assert calls() == 1
