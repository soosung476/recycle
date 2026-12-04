"""별도 데이터 관리 저장소: 파일 종류별 행 수·적재 기록, 원본 행 검색.

검색은 조건(AND)으로 전체 건수를 세고 한 페이지만 읽은 뒤, 그 페이지의 출처 파일명을 따로 읽는다
(파일 기록과 JOIN한 채 정렬하지 않아 큰 표에서도 정렬 대상이 원본 표 하나다).
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, String, func, select
from sqlalchemy.orm import Session

from app.raw_data.constants import RawKind
from app.raw_data.models import (
    RAW_MODELS,
    RawBin,
    RawBinCollection,
    RawBinMeasurement,
    RawLoadFile,
)

# 대소문자만 무시하고 비교한다(양쪽을 소문자로 바꾼 뒤 이진 콜레이션). 테이블 콜레이션
# (`utf8mb4_unicode_ci`)에 맡기면 악센트·전각 문자도 같게 본다.
_LOWERED_COLLATION = "utf8mb4_bin"


def contains_ignoring_case(column: Any, keyword: str) -> ColumnElement[bool]:
    lowered = func.lower(column, type_=String).collate(_LOWERED_COLLATION)
    return lowered.contains(keyword.lower(), autoescape=True)


def _number(value: float) -> Decimal:
    """DECIMAL 열과 정확히 비교하도록 십진수로 바꾼다(42.72 -> Decimal('42.72'))."""
    return Decimal(str(value))


def at_least(column: Any, minimum: float | None) -> list[ColumnElement[bool]]:
    return [] if minimum is None else [column >= _number(minimum)]


def at_most(column: Any, maximum: float | None) -> list[ColumnElement[bool]]:
    return [] if maximum is None else [column <= _number(maximum)]


def period(column: Any, start: datetime | None, end: datetime | None) -> list[ColumnElement[bool]]:
    """`시작 <= 값 < 종료`(주어진 쪽만)."""
    conditions: list[ColumnElement[bool]] = []
    if start is not None:
        conditions.append(column >= start)
    if end is not None:
        conditions.append(column < end)
    return conditions


def equals(column: Any, value: str | None) -> list[ColumnElement[bool]]:
    return [] if value is None else [column == value]


def contains(column: Any, keyword: str | None) -> list[ColumnElement[bool]]:
    return [] if keyword is None else [contains_ignoring_case(column, keyword)]


# ---- 파일 목록 ----


def count_rows(db: Session, kind: RawKind) -> int:
    model = RAW_MODELS[kind]
    return int(db.scalar(select(func.count()).select_from(model)) or 0)


def list_loads(db: Session, kind: RawKind) -> list[RawLoadFile]:
    """그 종류의 적재 기록(최신순: 적재 시각 역순, 같으면 ID 역순)."""
    query = (
        select(RawLoadFile)
        .where(RawLoadFile.kind == kind.value)
        .order_by(RawLoadFile.loaded_at.desc(), RawLoadFile.id.desc())
    )
    return list(db.scalars(query))


def file_names(db: Session, load_file_ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
    if not load_file_ids:
        return {}
    query = select(RawLoadFile.id, RawLoadFile.file_name).where(RawLoadFile.id.in_(load_file_ids))
    return {row.id: row.file_name for row in db.execute(query)}


# ---- 검색 ----


@dataclass(frozen=True)
class PageResult[T]:
    rows: list[T]
    total: int


def search[T: RawBin | RawBinMeasurement | RawBinCollection](
    db: Session,
    model: type[T],
    conditions: Sequence[ColumnElement[bool]],
    order_by: Sequence[Any],
    *,
    offset: int,
    limit: int,
) -> PageResult[T]:
    total = db.scalar(select(func.count()).select_from(model).where(*conditions))
    page = select(model).where(*conditions).order_by(*order_by).offset(offset).limit(limit)
    return PageResult(rows=list(db.scalars(page)), total=int(total or 0))
