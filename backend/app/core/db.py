"""DB 계층: SQLAlchemy 2.x 동기 엔진, 요청 단위 세션 의존성, KST 세션 시간대.

- URL 예: `mariadb+pymysql://<계정>:<비밀번호>@127.0.0.1:3306/<DB명>?charset=utf8mb4`
- 새 DB 연결마다 `SET time_zone = '+09:00'`을 실행한다(이벤트 리스너).
- 라우터는 `db: DbSession`(= `Annotated[Session, Depends(get_db)]`)으로 세션을 받는다.
  커밋은 서비스 계층이 명시적으로 하고, 예외가 나면 롤백한 뒤 세션을 닫는다.

동시 쓰기와 잠금 충돌(MariaDB 기본 REPEATABLE READ, `innodb_snapshot_isolation=ON`):
- 트랜잭션의 첫 일반 SELECT가 스냅숏을 만들고, 그 뒤에 다른 트랜잭션이 커밋한 행을 이 트랜잭션이
  잠그거나(`FOR UPDATE`) 고치면(UPDATE·DELETE) 1020 오류가 난다. 잠금 문장(`FOR UPDATE`·UPDATE)은
  스냅숏을 만들지 않으므로, 다른 요청과 겹치기 쉬운 쓰기는 앞선 조회 트랜잭션을 끝낸(rollback) 뒤
  새 트랜잭션의 첫 문장을 잠금 문장으로 시작한다(예: 로그아웃·토큰 갱신).
- 트랜잭션 하나로 끝나는 쓰기는 `retry_on_conflict`로 감싸 잠금 충돌(1020·1205·1213)이면 롤백하고
  처음부터 다시 한다.
- 그래도 남는 잠금 충돌은 API에서 409 `CONCURRENT_UPDATE`(다시 시도)로 응답한다
  (`app.core.errors`의 처리기). 다른 DB 오류는 500이다.
"""

import logging
from collections.abc import Callable, Iterator
from functools import lru_cache
from typing import Annotated, Any

from fastapi import Depends
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.engine import URL, make_url
from sqlalchemy.exc import ArgumentError, DBAPIError
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings

logger = logging.getLogger(__name__)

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

# 트랜잭션 전체를 롤백한 뒤 처음부터 다시 하면 되는 MariaDB 잠금 충돌 오류 번호:
# 1213 교착, 1205 잠금 대기 시간 초과, 1020 스냅숏 뒤에 바뀐 행 잠금(innodb_snapshot_isolation)
LOCK_CONFLICT_ERROR_CODES = frozenset({1020, 1205, 1213})


LOCK_CONFLICT_ATTEMPTS = 3


def db_error_code(exc: DBAPIError) -> int | None:
    """드라이버 오류 번호(예: 1213). 없으면 None."""
    args = getattr(exc.orig, "args", ())
    return args[0] if args and isinstance(args[0], int) else None


def is_lock_conflict(exc: DBAPIError) -> bool:
    return db_error_code(exc) in LOCK_CONFLICT_ERROR_CODES


def retry_on_conflict[T](
    db: Session,
    operation: Callable[[], T],
    *,
    label: str,
    attempts: int = LOCK_CONFLICT_ATTEMPTS,
    should_retry: Callable[[DBAPIError], bool] = is_lock_conflict,
) -> T:
    """트랜잭션 하나(커밋까지)인 `operation`을 실행하고, 잠금 충돌이면 롤백한 뒤 처음부터 다시 한다.

    다시 할 때는 새 트랜잭션이므로 그 사이 다른 요청이 커밋한 결과를 본다. `attempts`번 모두
    실패하거나 다시 해도 소용없는 DB 오류(연결 끊김 등, 커밋 여부를 알 수 없음)면 그 오류를 던진다.
    """
    attempt = 1
    while True:
        try:
            return operation()
        except DBAPIError as exc:
            db.rollback()
            if attempt >= attempts or not should_retry(exc):
                raise
            logger.warning(
                "%s DB 충돌(%s): 다시 시도 %d/%d", label, db_error_code(exc), attempt, attempts
            )
            attempt += 1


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
