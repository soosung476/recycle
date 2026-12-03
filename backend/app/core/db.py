"""DB 계층: SQLAlchemy 2.x 동기 엔진, 요청 단위 세션 의존성, KST 세션 시간대.

- URL 예: `mariadb+pymysql://<계정>:<비밀번호>@127.0.0.1:3306/<DB명>?charset=utf8mb4`
- 새 DB 연결마다 `SET time_zone = '+09:00'`을 실행한다(이벤트 리스너).
- 라우터는 `db: DbSession`(= `Annotated[Session, Depends(get_db)]`)으로 세션을 받는다.
  커밋은 서비스 계층이 명시적으로 하고, 예외가 나면 롤백한 뒤 세션을 닫는다.
"""

from collections.abc import Iterator
from functools import lru_cache
from typing import Annotated, Any

from fastapi import Depends
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings

SESSION_TIME_ZONE = "+09:00"


def _set_session_time_zone(dbapi_connection: Any, _connection_record: Any) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute(f"SET time_zone = '{SESSION_TIME_ZONE}'")
    finally:
        cursor.close()


def create_db_engine(url: str | URL, **kwargs: Any) -> Engine:
    """KST 세션 시간대 리스너를 붙인 엔진을 만든다. Alembic·테스트도 이 함수를 쓴다."""
    db_url = make_url(url)
    if "charset" not in db_url.query:
        db_url = db_url.update_query_dict({"charset": "utf8mb4"})
    options: dict[str, Any] = {"pool_pre_ping": True, "pool_recycle": 3600}
    options.update(kwargs)
    engine = create_engine(db_url, **options)
    event.listen(engine, "connect", _set_session_time_zone)
    return engine


@lru_cache
def get_engine() -> Engine:
    return create_db_engine(get_settings().database_url.get_secret_value())


@lru_cache
def get_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(bind=get_engine(), autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    """요청 단위 세션. 요청이 끝나면 닫고, 처리 중 예외가 나면 롤백한다."""
    session = get_sessionmaker()()
    try:
        yield session
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


DbSession = Annotated[Session, Depends(get_db)]


class UnsafeTestDatabaseError(RuntimeError):
    pass


TEST_DATABASE_SUFFIX = "_test"


def ensure_test_database_url(url: str | URL) -> URL:
    """테스트 세션 안전장치. DB명이 `_test`로 끝나지 않으면 거부한다(개발 DB 보호)."""
    try:
        db_url = make_url(url)
    except (ArgumentError, ValueError) as exc:  # 원문에 비밀번호가 있을 수 있어 싣지 않는다
        raise UnsafeTestDatabaseError("테스트 DB URL을 해석할 수 없습니다.") from exc
    database = db_url.database or ""
    if not database.endswith(TEST_DATABASE_SUFFIX) or database == TEST_DATABASE_SUFFIX:
        raise UnsafeTestDatabaseError(
            f"테스트 DB명은 '{TEST_DATABASE_SUFFIX}'로 끝나야 합니다(현재: '{database}'). "
            "테스트를 시작하지 않습니다."
        )
    return db_url
