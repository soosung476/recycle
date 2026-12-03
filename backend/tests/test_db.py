from datetime import datetime

import pytest
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from app.core import db as db_module
from app.core.config import BACKEND_DIR
from app.core.db import create_db_engine, get_db
from app.core.kst import now_kst
from app.models import Base


def test_app_db_session_time_zone_is_kst(db_session: Session) -> None:
    assert db_session.execute(text("SELECT @@session.time_zone")).scalar_one() == "+09:00"


def test_get_db_dependency_session_uses_kst_and_test_schema() -> None:
    sessions = get_db()
    session = next(sessions)
    try:
        assert session.execute(text("SELECT @@session.time_zone")).scalar_one() == "+09:00"
        assert session.execute(text("SELECT DATABASE()")).scalar_one().endswith("_test")
    finally:
        sessions.close()


def test_every_new_connection_sets_kst_time_zone(engine: Engine) -> None:
    fresh = create_db_engine(engine.url, poolclass=NullPool)
    try:
        for _ in range(2):  # NullPool이라 매번 새 DB 연결
            with fresh.connect() as connection:
                zone = connection.execute(text("SELECT @@session.time_zone")).scalar_one()
                db_now = connection.execute(text("SELECT NOW()")).scalar_one()
            assert zone == "+09:00"
            assert abs((db_now - now_kst()).total_seconds()) < 120
    finally:
        fresh.dispose()


def test_create_db_engine_adds_utf8mb4_charset_when_missing() -> None:
    engine = create_db_engine("mariadb+pymysql://u:p@127.0.0.1:3306/x_test")
    try:
        assert engine.url.query["charset"] == "utf8mb4"
    finally:
        engine.dispose()


class _FakeSession:
    def __init__(self) -> None:
        self.rolled_back = False
        self.closed = False

    def rollback(self) -> None:
        self.rolled_back = True

    def close(self) -> None:
        self.closed = True


def test_get_db_rolls_back_and_closes_on_error(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _FakeSession()
    monkeypatch.setattr(db_module, "get_sessionmaker", lambda: lambda: fake)
    sessions = get_db()
    assert next(sessions) is fake

    with pytest.raises(RuntimeError):
        sessions.throw(RuntimeError("boom"))

    assert fake.rolled_back and fake.closed


def test_get_db_closes_without_rollback_on_success(monkeypatch: pytest.MonkeyPatch) -> None:
    fake = _FakeSession()
    monkeypatch.setattr(db_module, "get_sessionmaker", lambda: lambda: fake)
    sessions = get_db()
    next(sessions)
    sessions.close()

    assert fake.closed and not fake.rolled_back


def test_test_schema_is_utf8mb4_case_insensitive(db_session: Session) -> None:
    charset, collation = db_session.execute(
        text(
            "SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME"
            " FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = DATABASE()"
        )
    ).one()

    assert charset == "utf8mb4"
    assert collation.startswith("utf8mb4_") and collation.endswith("_ci")


def test_test_schema_is_migrated_to_head(db_session: Session) -> None:
    script = ScriptDirectory.from_config(Config(str(BACKEND_DIR / "alembic.ini")))
    current = db_session.execute(text("SELECT version_num FROM alembic_version")).scalar_one()

    assert current == script.get_current_head()


def test_models_have_no_pending_migration(engine: Engine) -> None:
    with engine.connect() as connection:
        context = MigrationContext.configure(connection)
        assert compare_metadata(context, Base.metadata) == []


def test_now_kst_is_naive_second_precision() -> None:
    value = now_kst()
    assert value.tzinfo is None and value.microsecond == 0
    assert isinstance(value, datetime)
