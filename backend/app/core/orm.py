"""선언적 Base와 공통 믹스인·열 타입(E1·E2·E3).

- 기본 키: UUID v7을 `BINARY(16)`(빅엔디언 바이트)로 저장한다. 바이트 순서가 곧 생성 순서다.
- 시각: 초 단위 `DATETIME`, KST naive. 시간대가 있는 값은 KST로 바꾸고 소수 초는 버린다.
- 소프트 삭제: `deleted_at`(NULL이면 살아 있음).
- 테이블 옵션: InnoDB, utf8mb4 + 대소문자 무시 콜레이션(`mariadb_`·`mysql_` 접두 모두).
  Base를 상속하면 기본으로 붙고, 인덱스·제약을 더할 때는
  `__table_args__ = table_args(Index(...), ...)`로 쓴다.

모델 예:
    class Member(UUIDPrimaryKeyMixin, TimestampMixin, SoftDeleteMixin, Base):
        __tablename__ = "member"
        login_id: Mapped[str] = mapped_column(String(50), unique=True)

새 모델 모듈은 `app/models.py`에서 import해야 Alembic autogenerate가 본다.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import BINARY, DateTime, MetaData, func
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator

from app.core.ids import uuid7
from app.core.kst import now_kst, to_kst_naive

TABLE_CHARSET = "utf8mb4"
TABLE_COLLATION = "utf8mb4_unicode_ci"
# 앱 URL(`mariadb+pymysql://`)의 방언 이름은 "mariadb"이고, SQLAlchemy는 그 방언에서 `mariadb_`
# 접두 옵션만 CREATE TABLE에 넣는다(`mysql_` 접두는 무시). MySQL 방언으로 렌더링할 때를 위해
# 두 접두를 함께 둔다. 이 옵션이 없으면 테이블은 스키마 기본 문자셋·콜레이션에 기대게 된다.
TABLE_OPTIONS: dict[str, Any] = {
    f"{dialect}_{option}": value
    for dialect in ("mariadb", "mysql")
    for option, value in (
        ("engine", "InnoDB"),
        ("charset", TABLE_CHARSET),
        ("collate", TABLE_COLLATION),
    )
}

NAMING_CONVENTION = {
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
    "pk": "pk_%(table_name)s",
}


def table_args(*items: Any, **options: Any) -> tuple[Any, ...]:
    """인덱스·제약과 공통 테이블 옵션을 합친 `__table_args__`."""
    return (*items, {**TABLE_OPTIONS, **options})


class UUIDBinary(TypeDecorator[uuid.UUID]):
    """`uuid.UUID` <-> `BINARY(16)`."""

    impl = BINARY(16)
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> bytes | None:
        if value is None:
            return None
        if not isinstance(value, uuid.UUID):
            value = uuid.UUID(str(value))
        return value.bytes

    def process_result_value(self, value: Any, dialect: Dialect) -> uuid.UUID | None:
        return None if value is None else uuid.UUID(bytes=bytes(value))


class KSTDateTimeColumn(TypeDecorator[datetime]):
    """초 단위 `DATETIME`(KST naive)."""

    impl = DateTime(timezone=False)
    cache_ok = True

    def process_bind_param(self, value: Any, dialect: Dialect) -> datetime | None:
        return None if value is None else to_kst_naive(value)


class Base(DeclarativeBase):
    metadata = MetaData(naming_convention=NAMING_CONVENTION)
    __table_args__: Any = TABLE_OPTIONS


class UUIDPrimaryKeyMixin:
    id: Mapped[uuid.UUID] = mapped_column(UUIDBinary(), primary_key=True, default=uuid7)


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(
        KSTDateTimeColumn(),
        nullable=False,
        default=now_kst,
        server_default=func.current_timestamp(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        KSTDateTimeColumn(),
        nullable=False,
        default=now_kst,
        onupdate=now_kst,
        server_default=func.current_timestamp(),
    )


class SoftDeleteMixin:
    deleted_at: Mapped[datetime | None] = mapped_column(
        KSTDateTimeColumn(), nullable=True, default=None
    )

    @property
    def is_deleted(self) -> bool:
        return self.deleted_at is not None

    def soft_delete(self, at: datetime | None = None) -> None:
        self.deleted_at = to_kst_naive(at) if at is not None else now_kst()
