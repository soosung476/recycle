"""Alembic 실행 환경.

- DB URL: `config.attributes["database_url"]`(테스트에서 넘김) > 앱 설정 `DATABASE_URL`(.env).
- 대상 메타데이터: `app.models.Base.metadata`(기능 모델은 app/models.py에서 import).
- 연결은 앱과 같은 `create_db_engine`으로 만들어 세션 시간대가 KST(+09:00)다.
- 공통 열 타입은 앱 코드에 묶이지 않게 기본 SQLAlchemy 타입으로 렌더링한다.
"""

from logging.config import fileConfig
from typing import Any

from alembic import context
from sqlalchemy import Connection
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.db import create_db_engine
from app.core.orm import KSTDateTimeColumn, UUIDBinary
from app.models import Base

config = context.config

if config.config_file_name is not None and config.attributes.get("configure_logging", True):
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def database_url() -> str:
    url = config.attributes.get("database_url")
    return str(url) if url else get_settings().database_url.get_secret_value()


def render_item(type_: str, obj: Any, autogen_context: Any) -> str | bool:
    if type_ == "type" and isinstance(obj, UUIDBinary):
        return "sa.BINARY(length=16)"
    if type_ == "type" and isinstance(obj, KSTDateTimeColumn):
        return "sa.DateTime()"
    return False


def configure_context(**kwargs: Any) -> None:
    context.configure(
        target_metadata=target_metadata,
        render_item=render_item,
        compare_type=True,
        **kwargs,
    )


def run_migrations_offline() -> None:
    configure_context(url=database_url(), literal_binds=True, dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()


def run_with_connection(connection: Connection) -> None:
    configure_context(connection=connection)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    engine = create_db_engine(database_url(), poolclass=NullPool)
    try:
        with engine.connect() as connection:
            run_with_connection(connection)
    finally:
        engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
