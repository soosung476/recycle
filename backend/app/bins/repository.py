"""수거함 목록·상세 저장소: 그 기간의 반영된 최신 상태 행(result_bin_latest)과 수거함 기준 정보
(raw_bins)를 범위로 걸러 읽는다.

현재 결과의 행만 기간별로 남아 있으므로(⑥-2) `period_start` 조건이 곧 그 기간 현재 결과다. 범위
조건은 `app.zones.scope.zone_condition`이다.
"""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import ColumnElement, and_, case, func, literal, select
from sqlalchemy.orm import Mapped, Session
from sqlalchemy.sql.elements import UnaryExpression

from app.raw_data.models import RawBin
from app.results.models import ResultBinLatest
from app.zones.scope import zone_condition
from app.zones.service import ZoneScope

L = ResultBinLatest


def bin_types(db: Session, scope: ZoneScope) -> list[str]:
    """범위 안 raw_bins의 수거함 유형(문자열 오름차순)."""
    query = select(RawBin.bin_type).where(zone_condition(RawBin.zone_id, scope)).distinct()
    return sorted(db.scalars(query))


def keyword_condition(
    bin_id: Mapped[str], bin_name: Mapped[str], keyword: str
) -> ColumnElement[bool]:
    """bin_id·bin_name 부분 일치. 대소문자 무시(bin_id는 이진 콜레이션이라 LOWER로 맞춤), %·_는
    문자 그대로(autoescape). 관리자 조치 요청 목록(⑧-1)도 같은 조건을 쓴다."""
    word = keyword.lower()
    return func.lower(bin_id).contains(word, autoescape=True) | func.lower(bin_name).contains(
        word, autoescape=True
    )


@dataclass(frozen=True)
class LatestFilter:
    """목록 조건(탭·status·정렬·페이지 제외)."""

    period_start: datetime
    scope: ZoneScope
    zone_id: str | None
    bin_type: str | None
    keyword: str | None

    def base(self) -> list[ColumnElement[bool]]:
        """범위·zone_id·bin_type(keyword 제외). 이 조건의 행이 없으면 목록 result는 null."""
        conditions = [L.period_start == self.period_start, zone_condition(L.zone_id, self.scope)]
        if self.zone_id is not None:
            conditions.append(L.zone_id == self.zone_id)
        if self.bin_type is not None:
            conditions.append(L.bin_type == self.bin_type)
        return conditions

    def with_keyword(self) -> list[ColumnElement[bool]]:
        conditions = self.base()
        if self.keyword is not None:
            conditions.append(keyword_condition(L.bin_id, L.bin_name, self.keyword))
        return conditions


def has_rows(db: Session, where: LatestFilter) -> bool:
    query = select(literal(1)).where(*where.base()).limit(1)
    return db.scalar(query) is not None


@dataclass(frozen=True)
class TabCounts:
    recommended: int
    all: int
    unknown: int
    over: int
    normal: int


def tab_counts(db: Session, where: LatestFilter) -> TabCounts:
    """조건(keyword 포함)의 탭별 건수. all = 초과 + 정상(미확인 제외)."""

    def count_of(condition: ColumnElement[bool]) -> ColumnElement[int]:
        return func.coalesce(func.sum(case((condition, 1), else_=0)), 0)

    query = select(
        count_of(L.is_over_threshold == 1),
        count_of(L.is_over_threshold == 0),
        count_of(L.is_over_threshold.is_(None)),
    ).where(*where.with_keyword())
    over, normal, unknown = (int(value) for value in db.execute(query).one())
    return TabCounts(recommended=over, all=over + normal, unknown=unknown, over=over, normal=normal)


def _nulls_last(column: ColumnElement, descending: bool) -> list[UnaryExpression]:
    """NULL은 방향과 무관하게 맨 뒤."""
    ordered = column.desc() if descending else column.asc()
    return [column.is_(None).asc(), ordered]


def order_by_columns(key: str, descending: bool) -> list[ColumnElement | UnaryExpression]:
    """정렬 키 -> ORDER BY(동점은 bin_id asc). key는 `BinSortKey` 값."""
    columns: dict[str, list[ColumnElement]] = {
        "bin_id": [L.bin_id],
        "bin_name": [L.bin_name],
        "zone": [L.zone_name, L.zone_id],
        "fill_pct": [L.fill_pct],
        "excess_pct": [L.fill_pct - L.threshold_pct],
        "measured_at": [L.measured_at],
        "last_collected_at": [L.last_collected_at],
    }
    ordering: list[ColumnElement | UnaryExpression] = []
    for column in columns[key]:
        ordering.extend(_nulls_last(column, descending))
    if key != "bin_id":
        ordering.append(L.bin_id.asc())
    return ordering


RECOMMENDED_ORDER: list[ColumnElement | UnaryExpression] = [
    *_nulls_last(L.fill_pct - L.threshold_pct, True),
    *_nulls_last(L.fill_pct, True),
    L.bin_id.asc(),
]


def page_rows(
    db: Session,
    where: LatestFilter,
    tab_condition: ColumnElement[bool],
    ordering: list[ColumnElement | UnaryExpression],
    *,
    offset: int,
    limit: int,
) -> list[ResultBinLatest]:
    query = (
        select(L)
        .where(and_(*where.with_keyword(), tab_condition))
        .order_by(*ordering)
        .offset(offset)
        .limit(limit)
    )
    return list(db.scalars(query))


def latest_row(
    db: Session, period_start: datetime, scope: ZoneScope, bin_id: str
) -> ResultBinLatest | None:
    """그 기간 현재 최신 상태 행 하나. 없으면 None."""
    query = select(L).where(
        L.period_start == period_start, zone_condition(L.zone_id, scope), L.bin_id == bin_id
    )
    return db.scalar(query)


def find_raw_bin(db: Session, bin_id: str) -> RawBin | None:
    """bin_id가 정확히 같은(대소문자 구분) 수거함 기준 정보. 없으면 None."""
    return db.scalar(select(RawBin).where(RawBin.bin_id == bin_id))
