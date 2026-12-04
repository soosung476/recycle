"""만료·폐기 토큰 정리 주기 작업(AC-15)."""

from contextlib import nullcontext
from datetime import datetime, timedelta

import pytest
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.interval import IntervalTrigger
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth import service as auth_service
from app.auth.models import RefreshToken, RefreshTokenFamily
from app.auth.service import cleanup_expired_tokens, purge_stale_tokens
from app.core import scheduler as scheduler_module
from app.core.ids import uuid7
from app.jobs import register_jobs
from app.members.models import Member
from tests.auth_support import make_member

NOW = datetime(2026, 12, 3, 12, 0, 0)


def _family(
    db: Session,
    member: Member,
    *,
    expires_at: datetime,
    revoked_at: datetime | None = None,
    tokens: int = 1,
) -> RefreshTokenFamily:
    family = RefreshTokenFamily(
        id=uuid7(),
        member_id=member.id,
        logged_in_at=expires_at - timedelta(hours=24),
        expires_at=expires_at,
        revoked_at=revoked_at,
    )
    db.add(family)
    db.flush()
    for index in range(tokens):
        db.add(
            RefreshToken(
                family_id=family.id,
                token_hash=uuid7().hex + uuid7().hex,
                created_at=family.logged_in_at,
                expires_at=expires_at,
                used_at=family.logged_in_at if index < tokens - 1 else None,
                revoked_at=revoked_at,
            )
        )
    db.flush()
    return family


@pytest.fixture
def families(db_session: Session, roles: None) -> dict[str, RefreshTokenFamily]:
    member = make_member(db_session, "alice01")
    result = {
        # 보존 기간(7일)이 지난 만료·폐기 묶음: 지운다
        "expired_8d": _family(db_session, member, expires_at=NOW - timedelta(days=8), tokens=3),
        "revoked_8d": _family(
            db_session,
            member,
            expires_at=NOW - timedelta(days=7, hours=-12),
            revoked_at=NOW - timedelta(days=8),
            tokens=2,
        ),
        # 보존 기간 안: 남긴다
        "expired_6d": _family(db_session, member, expires_at=NOW - timedelta(days=6)),
        "revoked_1d": _family(
            db_session,
            member,
            expires_at=NOW + timedelta(hours=1),
            revoked_at=NOW - timedelta(days=1),
        ),
        # 유효: 남긴다(사용한 토큰도 재사용 감지를 위해 남긴다)
        "valid": _family(db_session, member, expires_at=NOW + timedelta(hours=20), tokens=2),
    }
    db_session.commit()
    return result


def _remaining(db: Session) -> tuple[set[object], dict[object, int]]:
    family_ids = set(db.scalars(select(RefreshTokenFamily.id)))
    token_counts: dict[object, int] = {}
    for family_id in db.scalars(select(RefreshToken.family_id)):
        token_counts[family_id] = token_counts.get(family_id, 0) + 1
    return family_ids, token_counts


def test_purge_removes_only_stale_tokens_and_is_idempotent(
    db_session: Session, families: dict[str, RefreshTokenFamily]
) -> None:
    assert purge_stale_tokens(db_session, NOW) == (5, 2)
    db_session.commit()

    family_ids, token_counts = _remaining(db_session)
    kept = {families[name].id for name in ("expired_6d", "revoked_1d", "valid")}
    assert family_ids == kept
    assert token_counts == {
        families["expired_6d"].id: 1,
        families["revoked_1d"].id: 1,
        families["valid"].id: 2,
    }

    assert purge_stale_tokens(db_session, NOW) == (0, 0)
    assert _remaining(db_session) == (family_ids, token_counts)


def test_cleanup_job_uses_own_session_and_commits(
    db_session: Session,
    families: dict[str, RefreshTokenFamily],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_service, "get_sessionmaker", lambda: lambda: nullcontext(db_session))
    monkeypatch.setattr(auth_service, "now_kst", lambda: NOW)

    cleanup_expired_tokens()
    cleanup_expired_tokens()

    family_ids, _ = _remaining(db_session)
    assert families["expired_8d"].id not in family_ids
    assert families["revoked_8d"].id not in family_ids
    assert families["valid"].id in family_ids


def test_register_jobs_adds_token_cleanup_as_exclusive_job(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    scheduler = BackgroundScheduler()
    register_jobs(scheduler)

    job = scheduler.get_job("token_cleanup")
    assert job is not None
    assert isinstance(job.trigger, IntervalTrigger)
    assert job.trigger.interval == timedelta(minutes=60)
    assert job.func.__wrapped__ is cleanup_expired_tokens  # exclusive_job이 감싼 함수

    calls: list[tuple[str, object]] = []
    monkeypatch.setattr(
        scheduler_module,
        "run_with_db_lock",
        lambda name, func: calls.append((name, func)) or True,
    )
    assert job.func() is True
    assert calls == [("token_cleanup", cleanup_expired_tokens)]
