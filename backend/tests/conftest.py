"""테스트 공통 기반.

세션 시작 시(`pytest_sessionstart`):
1. `TEST_DATABASE_URL`의 DB명이 `_test`로 끝나지 않으면 테스트 세션을 시작하지 않는다.
2. 앱이 쓰는 `DATABASE_URL`을 테스트 URL로 바꾸고, 스케줄러를 끄고, 로그를 임시 폴더로 보낸다.
3. 테스트 스키마에 Alembic 마이그레이션(head)을 적용한다.

격리: `db_session`은 테스트마다 연결 하나에서 바깥 트랜잭션을 열고 끝나면 롤백한다. 앱 코드의
`commit()`은 SAVEPOINT로 처리되므로 테스트 간 데이터가 섞이지 않는다. `client`는 같은 세션을
`get_db` 의존성으로 주입하므로 테스트가 넣은 데이터를 API가 그대로 본다.
(DDL은 MariaDB에서 암묵적으로 커밋되므로 테이블을 만드는 테스트는 별도 연결을 쓰고 직접 지운다.)
"""

import os
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app.core.clock import get_clock
from app.core.config import BACKEND_DIR, Settings, get_settings
from app.core.db import (
    UnsafeTestDatabaseError,
    ensure_test_database_url,
    get_db,
    get_engine,
    get_sessionmaker,
)
from app.core.kst import now_kst
from app.factory import create_app
from app.members.service import seed_roles
from tests.auth_support import FakeClock
from tests.permission_support import seed_all


def run_migrations(database_url: str) -> None:
    config = Config(str(BACKEND_DIR / "alembic.ini"))
    config.attributes["database_url"] = database_url
    config.attributes["configure_logging"] = False
    command.upgrade(config, "head")


def prepare_test_environment() -> str:
    """테스트 세션 준비. 안전하지 않은 테스트 DB면 `UnsafeTestDatabaseError`."""
    settings = Settings()
    test_url = ensure_test_database_url(settings.test_database_url.get_secret_value())
    url = test_url.render_as_string(hide_password=False)

    os.environ["DATABASE_URL"] = url
    os.environ["SCHEDULER_ENABLED"] = "false"
    log_dir = Path(tempfile.mkdtemp(prefix="recycle-test-logs-"))
    os.environ["LOG_FILE"] = str(log_dir / "app.log")
    get_settings.cache_clear()
    get_engine.cache_clear()
    get_sessionmaker.cache_clear()

    run_migrations(url)
    return url


def pytest_sessionstart(session: pytest.Session) -> None:
    try:
        prepare_test_environment()
    except UnsafeTestDatabaseError as exc:
        pytest.exit(str(exc), returncode=pytest.ExitCode.USAGE_ERROR)


@pytest.fixture(scope="session")
def engine() -> Engine:
    engine = get_engine()
    assert engine.url.database is not None and engine.url.database.endswith("_test")
    return engine


@pytest.fixture
def db_session(engine: Engine) -> Iterator[Session]:
    connection = engine.connect()
    transaction = connection.begin()
    session = Session(
        bind=connection,
        join_transaction_mode="create_savepoint",
        autoflush=False,
        expire_on_commit=False,
    )
    try:
        yield session
    finally:
        session.close()
        transaction.rollback()
        connection.close()


@pytest.fixture
def app(db_session: Session) -> FastAPI:
    application = create_app()

    def override_get_db() -> Iterator[Session]:
        yield db_session

    application.dependency_overrides[get_db] = override_get_db
    return application


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def roles(db_session: Session) -> None:
    """역할 4개 시드(테스트 트랜잭션 안, 끝나면 롤백)."""
    seed_roles(db_session)
    db_session.commit()


@pytest.fixture
def seeded(db_session: Session) -> None:
    """역할·메뉴·기본 권한·기본 위임 시드(테스트 트랜잭션 안, 끝나면 롤백)."""
    seed_all(db_session)


@pytest.fixture
def clock(app: FastAPI) -> FakeClock:
    """앱의 시계를 바꿔 끼운다. `clock.advance(minutes=15)`로 시각을 앞으로 옮긴다."""
    fake = FakeClock(now_kst())
    app.dependency_overrides[get_clock] = lambda: fake
    return fake
