"""로그아웃·묶음 일괄 폐기·내 정보 수정이 다른 요청과 겹칠 때(R-8·AC-10, 잠금 충돌 처리).

MariaDB(REPEATABLE READ, `innodb_snapshot_isolation=ON`)는 일반 SELECT로 스냅숏을 만든 트랜잭션이
그 뒤에 다른 트랜잭션이 바꾼 행을 잠그거나 고치면 1020 오류를 낸다. 예전 로그아웃은 토큰을 일반
조회한 뒤 묶음·토큰을 UPDATE해, 겹친 로그아웃이나 갱신이 그 사이에 커밋하면 500(쿠키 삭제 없음)으로
끝나고 갱신과 겹친 경우 묶음이 폐기되지 않았다.

- 로그아웃은 언제나 204와 쿠키 삭제로 끝나고, 겹친 갱신이 만든 새 토큰까지 묶음 전체가 폐기된다.
- 다시 해도 풀리지 않는 잠금 충돌은 500이 아니라 409 `CONCURRENT_UPDATE`(다시 시도)다.

실제 DB 연결 여러 개로 재현한다(테스트 스키마에 커밋하고 끝나면 지움). 잠금 충돌 재시도는 가짜
오류로 확인한다(테스트 트랜잭션 안).
"""

import threading
from collections.abc import Callable, Iterator
from datetime import datetime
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
from app.auth.models import RefreshToken, RefreshTokenFamily
from app.auth.tokens import hash_refresh_token
from app.core.db import LOCK_CONFLICT_ATTEMPTS, get_sessionmaker
from app.core.kst import now_kst
from app.factory import create_app
from app.me import service as me_service
from app.members.models import Member
from app.members.service import seed_roles
from tests.auth_support import (
    FakeClock,
    Tokens,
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
    snapshot_isolation_on,
    wait_for_blocked_statement,
    wait_until_done_or_blocked,
)

LOGOUT = "/api/v1/auth/logout"
REFRESH = "/api/v1/auth/refresh"
ME = "/api/v1/auth/me"
PROFILE = "/api/v1/me"
RACE_LOGIN_ID = "writerace01"
CONFLICT_BODY = {
    "code": "CONCURRENT_UPDATE",
    "message": "다른 요청이 같은 정보를 동시에 바꾸고 있어 처리하지 못했습니다. 다시 시도하세요.",
}


@pytest.fixture
def race_member(engine: Engine) -> Iterator[None]:
    delete_committed_members(engine, [RACE_LOGIN_ID])
    with get_sessionmaker()() as db:
        seed_roles(db)
        db.commit()
        make_member(db, RACE_LOGIN_ID)
    yield
    delete_committed_members(engine, [RACE_LOGIN_ID])


def _committed_rows(engine: Engine) -> tuple[list[RefreshTokenFamily], list[RefreshToken]]:
    with Session(engine) as db:
        member_ids = select(Member.id).where(Member.login_id == RACE_LOGIN_ID)
        families = list(
            db.scalars(
                select(RefreshTokenFamily).where(RefreshTokenFamily.member_id.in_(member_ids))
            )
        )
        tokens = list(
            db.scalars(
                select(RefreshToken).where(
                    RefreshToken.family_id.in_([family.id for family in families])
                )
            )
        )
    return families, tokens


def _assert_logged_out(response: httpx.Response) -> None:
    assert response.status_code == 204, response.text
    cleared = set_cookies(response)
    assert cleared["access_token"].attrs["max-age"] == "0"
    assert cleared["refresh_token"].attrs["max-age"] == "0"


def _assert_session_rejected(app: Any, tokens: Tokens) -> None:
    me = send(TestClient(app), "GET", ME, cookies={"access_token": tokens.access})
    assert me.status_code == 401
    refreshed = send(TestClient(app), "POST", REFRESH, cookies=tokens.cookies(access=False))
    assert refreshed.status_code == 401


# ---- R2-1: 겹친 로그아웃 ----


def test_logout_succeeds_when_another_logout_commits_in_between(
    engine: Engine, race_member: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """이 요청이 묶음을 찾은 뒤·폐기하기 전에 같은 쿠키의 다른 로그아웃이 먼저 끝나 커밋한 경우."""
    app = create_app()  # get_db를 바꾸지 않는다: 요청마다 실제 세션(연결)을 쓰고 커밋한다.
    tokens = login(TestClient(app), RACE_LOGIN_ID)
    revoke_families = repository.revoke_families
    interleaved: list[str] = []

    def revoke_after_other_logout(db: Session, family_ids: list[Any], now: datetime) -> None:
        if not interleaved:
            interleaved.append("other logout committed")
            with get_sessionmaker()() as other:
                auth_service.logout(
                    other, refresh_token=tokens.refresh, access_token=tokens.access, now=now
                )
        revoke_families(db, family_ids, now)

    monkeypatch.setattr(repository, "revoke_families", revoke_after_other_logout)

    response = send(TestClient(app), "POST", LOGOUT, cookies=tokens.cookies())

    assert interleaved == ["other logout committed"]
    _assert_logged_out(response)
    families, rows = _committed_rows(engine)
    assert len(families) == 1 and families[0].revoked_at is not None
    assert rows and all(row.revoked_at is not None for row in rows)
    _assert_session_rejected(app, tokens)


def _logout_together(app: Any, tokens: Tokens, count: int = 2) -> list[httpx.Response]:
    """같은 쿠키로 로그아웃 `count`개를 한꺼번에 보낸다(Barrier로 시작을 맞춤)."""
    barrier = threading.Barrier(count)

    def logout() -> httpx.Response:
        barrier.wait(timeout=10)
        return send(TestClient(app), "POST", LOGOUT, cookies=tokens.cookies())

    threads = [in_thread(logout) for _ in range(count)]
    for thread, _ in threads:
        thread.start()
    for thread, _ in threads:
        thread.join(timeout=60)
    responses = []
    for _, result in threads:
        assert "error" not in result, result
        response = result["response"]
        assert isinstance(response, httpx.Response)
        responses.append(response)
    return responses


def test_concurrent_logouts_with_same_cookies_all_return_204(
    engine: Engine, race_member: None
) -> None:
    app = create_app()
    for _ in range(5):
        tokens = login(TestClient(app), RACE_LOGIN_ID)
        for response in _logout_together(app, tokens):
            _assert_logged_out(response)
        _assert_session_rejected(app, tokens)
    families, _ = _committed_rows(engine)
    assert len(families) == 5 and all(family.revoked_at is not None for family in families)


# ---- R2-1: 갱신과 겹친 로그아웃 ----

HELD_TOKEN = "overlap-held-token"
NEXT_TOKEN = "overlap-next-token"


def test_logout_overlapping_refresh_revokes_family_including_rotated_token(
    engine: Engine, race_member: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """갱신이 묶음·토큰 행을 잠근 채 새 토큰을 만드는 사이 로그아웃이 묶음 폐기 UPDATE에서
    기다리는 경우. 갱신이 커밋한 뒤 로그아웃이 이어서 새 토큰까지 폐기해야 한다
    (예전: 1020 -> 500, 묶음 유지)."""
    source = PausingTokenSource(
        [HELD_TOKEN, NEXT_TOKEN],
        pause_on=2,
        resume_when=lambda: wait_for_blocked_statement(engine, "UPDATE refresh_token_family%"),
    )
    monkeypatch.setattr(auth_service, "new_refresh_token", source)
    app = create_app()
    tokens = login(TestClient(app), RACE_LOGIN_ID)
    assert tokens.refresh == HELD_TOKEN

    refresher, refreshed = in_thread(
        lambda: send(TestClient(app), "POST", REFRESH, cookies={"refresh_token": HELD_TOKEN})
    )
    refresher.start()
    assert source.paused.wait(timeout=10)  # 갱신이 행을 잠근 채 멈춤
    response = send(TestClient(app), "POST", LOGOUT, cookies=tokens.cookies())
    refresher.join(timeout=60)

    assert source.resumed_after_wait  # 로그아웃이 실제로 묶음 행 잠금을 기다렸다
    _assert_logged_out(response)
    rotated = refreshed.get("response")
    assert isinstance(rotated, httpx.Response) and rotated.status_code == 200, refreshed
    renewed = tokens_from(rotated)
    assert renewed.refresh == NEXT_TOKEN

    families, rows = _committed_rows(engine)
    assert len(families) == 1 and families[0].revoked_at is not None
    assert {row.token_hash for row in rows} == {
        hash_refresh_token(HELD_TOKEN),
        hash_refresh_token(NEXT_TOKEN),
    }
    assert all(row.revoked_at is not None for row in rows)
    _assert_session_rejected(app, renewed)


# ---- R2-2: 묶음 일괄 폐기(계정 비활성화 등에서 사용)와 겹친 갱신 ----


def test_revoke_all_sessions_waits_for_concurrent_refresh_and_revokes_its_family(
    engine: Engine, race_member: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    """일괄 폐기가 묶음을 찾은 뒤 같은 묶음의 갱신이 시작된 경우. 예전에는 갱신이 먼저 커밋해 폐기
    UPDATE가 1020으로 실패했다. 지금은 묶음 행을 잠가 갱신이 폐기 뒤로 밀리고 401을 받는다."""
    app = create_app()
    phone = login(TestClient(app), RACE_LOGIN_ID)
    laptop = login(TestClient(app), RACE_LOGIN_ID)
    refresher, refreshed = in_thread(
        lambda: send(TestClient(app), "POST", REFRESH, cookies=phone.cookies(access=False))
    )
    revoke_families = repository.revoke_families
    refresh_state: list[str] = []

    def revoke_after_refresh_started(db: Session, family_ids: list[Any], now: datetime) -> None:
        if not refresh_state:
            refresher.start()
            refresh_state.append(wait_until_done_or_blocked(refresher, engine))
        revoke_families(db, family_ids, now)

    monkeypatch.setattr(repository, "revoke_families", revoke_after_refresh_started)
    with get_sessionmaker()() as db:
        member_id = db.scalar(select(Member.id).where(Member.login_id == RACE_LOGIN_ID))
        assert member_id is not None
        db.rollback()  # 호출한 쪽이 새 트랜잭션에서 부르는 경우
        revoked = auth_service.revoke_all_sessions(db, member_id, now_kst())
        db.commit()
    refresher.join(timeout=60)

    assert refresh_state == ["blocked"]  # 갱신이 묶음 행 잠금을 기다렸다
    assert revoked == 2
    rejected = refreshed.get("response")
    assert isinstance(rejected, httpx.Response) and rejected.status_code == 401, refreshed
    families, rows = _committed_rows(engine)
    assert len(families) == 2 and all(family.revoked_at is not None for family in families)
    assert len(rows) == 2
    assert all(row.revoked_at is not None and row.used_at is None for row in rows)
    for tokens in (phone, laptop):
        _assert_session_rejected(app, tokens)


# ---- R2-2: 같은 회원 행을 먼저 바꾼 요청이 있으면 409 CONCURRENT_UPDATE(500 아님) ----


def test_profile_update_after_concurrent_commit_is_409_and_retry_succeeds(
    engine: Engine, race_member: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    if not snapshot_isolation_on(engine):
        # 스냅숏 격리가 꺼진 서버는 이 경합에서 충돌 없이 나중 쓰기가 이긴다(200). 확인할 1020
        # 충돌이 생기지 않으므로 건너뛴다(내 정보 수정은 명세상 version 검사 대상이 아님, B6).
        pytest.skip("innodb_snapshot_isolation=OFF 서버: 1020 충돌이 생기지 않음")
    app = create_app()
    tokens = login(TestClient(app), RACE_LOGIN_ID)
    flush_or_conflict = me_service.flush_or_conflict
    interleaved: list[str] = []

    def flush_after_other_tab_saved(db: Session) -> None:
        if not interleaved:
            interleaved.append("other tab saved")
            with get_sessionmaker()() as other:
                member = other.scalar(select(Member).where(Member.login_id == RACE_LOGIN_ID))
                assert member is not None
                member.display_name = "다른 탭"
                other.commit()
        flush_or_conflict(db)

    monkeypatch.setattr(me_service, "flush_or_conflict", flush_after_other_tab_saved)

    def patch(name: str) -> httpx.Response:
        return send(
            TestClient(app), "PATCH", PROFILE, cookies=tokens.cookies(), json={"display_name": name}
        )

    conflicted = patch("이 탭")

    assert interleaved == ["other tab saved"]
    assert conflicted.status_code == 409, conflicted.text
    assert conflicted.json() == CONFLICT_BODY
    with Session(engine) as db:
        name = db.scalar(select(Member.display_name).where(Member.login_id == RACE_LOGIN_ID))
    assert name == "다른 탭"  # 실패한 요청은 아무것도 바꾸지 않았다

    retried = patch("이 탭")
    assert retried.status_code == 200, retried.text
    assert retried.json()["display_name"] == "이 탭"


# ---- 로그아웃의 잠금 충돌 재시도(가짜 오류, 테스트 트랜잭션 안) ----


def _db_error(code: int) -> OperationalError:
    return OperationalError("UPDATE …", {}, pymysql.err.OperationalError(code, "x"))


def _failing_revoke(monkeypatch: pytest.MonkeyPatch, codes: list[int]) -> Callable[[], int]:
    original = repository.revoke_families
    calls = 0

    def flaky(*args: Any, **kwargs: Any) -> None:
        nonlocal calls
        calls += 1
        if calls <= len(codes):
            raise _db_error(codes[calls - 1])
        original(*args, **kwargs)

    monkeypatch.setattr(repository, "revoke_families", flaky)
    return lambda: calls


@pytest.mark.parametrize("code", [1020, 1205, 1213])
def test_logout_retries_after_lock_conflict(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
    code: int,
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    calls = _failing_revoke(monkeypatch, [code])

    response = send(client, "POST", LOGOUT, cookies=tokens.cookies())

    _assert_logged_out(response)
    assert calls() == 2
    assert send(client, "GET", ME, cookies=tokens.cookies()).status_code == 401


def test_logout_that_keeps_conflicting_is_409_and_keeps_cookies(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    calls = _failing_revoke(monkeypatch, [1213] * LOCK_CONFLICT_ATTEMPTS)

    response = send(client, "POST", LOGOUT, cookies=tokens.cookies())

    assert response.status_code == 409
    assert response.json() == CONFLICT_BODY
    assert calls() == LOCK_CONFLICT_ATTEMPTS
    # 폐기하지 못했으므로 쿠키를 지우지 않는다(다시 로그아웃할 수 있게).
    assert set_cookies(response) == {}
    assert send(client, "GET", ME, cookies=tokens.cookies()).status_code == 200


def test_logout_does_not_retry_other_db_errors(
    client: TestClient,
    db_session: Session,
    roles: None,
    clock: FakeClock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    make_member(db_session, "alice01")
    tokens = login(client, "alice01")
    calls = _failing_revoke(monkeypatch, [2013])  # 연결 끊김: 커밋 여부를 알 수 없음

    response = send(client, "POST", LOGOUT, cookies=tokens.cookies())

    assert response.status_code == 500
    assert response.json()["code"] == "INTERNAL_ERROR"
    assert calls() == 1
