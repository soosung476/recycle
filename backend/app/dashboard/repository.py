"""대시보드 저장소: 그 기간의 반영된 결과 행(result_bin_latest·result_bin_hourly)을 범위로
걸러 읽는다.

현재 결과의 행만 기간별로 남아 있으므로(⑥-2) `period_start` 조건이 곧 그 기간 현재 결과다. 원본
CSV 테이블은 읽지 않는다. 범위 조건은 `app.zones.scope.zone_condition`이고 `zone_id`를 주면 그
구역만이다.
"""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.orm import Session

from app.results.models import ResultBinHourly, ResultBinLatest
from app.zones.scope import zone_condition
from app.zones.service import ZoneScope


def _conditions(
    model: type[ResultBinLatest] | type[ResultBinHourly],
    period_start: datetime,
    scope: ZoneScope,
    zone_id: str | None,
) -> list[ColumnElement[bool]]:
    conditions = [model.period_start == period_start, zone_condition(model.zone_id, scope)]
    if zone_id is not None:
        conditions.append(model.zone_id == zone_id)
    return conditions


@dataclass(frozen=True)
class LatestBinRow:
    """최신 상태 1행(대시보드가 쓰는 열만)."""

    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    threshold_pct: Decimal
    is_over_threshold: int | None


def latest_bins(
    db: Session, period_start: datetime, scope: ZoneScope, zone_id: str | None
) -> list[LatestBinRow]:
    """범위 안 최신 상태 행(zone_id -> bin_id 순)."""
    query = (
        select(
            ResultBinLatest.bin_id,
            ResultBinLatest.bin_name,
            ResultBinLatest.zone_id,
            ResultBinLatest.zone_name,
            ResultBinLatest.threshold_pct,
            ResultBinLatest.is_over_threshold,
        )
        .where(*_conditions(ResultBinLatest, period_start, scope, zone_id))
        .order_by(ResultBinLatest.zone_id, ResultBinLatest.bin_id)
    )
    return [LatestBinRow(*row) for row in db.execute(query)]


@dataclass(frozen=True)
class ZoneHourlyTotal:
    """구역 하나의 시간대 집계 합."""

    zone_id: str
    zone_name: str
    measurement_count: int
    over_count: int


def hourly_totals_by_zone(
    db: Session, period_start: datetime, scope: ZoneScope, zone_id: str | None
) -> list[ZoneHourlyTotal]:
    """범위 안 시간대 집계 행의 구역별 measurement_count·over_count 합(zone_id 순)."""
    query = (
        select(
            ResultBinHourly.zone_id,
            func.min(ResultBinHourly.zone_name),
            func.sum(ResultBinHourly.measurement_count),
            func.sum(ResultBinHourly.over_count),
        )
        .where(*_conditions(ResultBinHourly, period_start, scope, zone_id))
        .group_by(ResultBinHourly.zone_id)
        .order_by(ResultBinHourly.zone_id)
    )
    return [
        ZoneHourlyTotal(zone, name, int(measurements), int(overs))
        for zone, name, measurements, overs in db.execute(query)
    ]


def bin_hourly_rows(
    db: Session, period_start: datetime, scope: ZoneScope, bin_id: str
) -> list[ResultBinHourly]:
    """한 수거함의 시간대 집계 행(hour_start 순)."""
    query = (
        select(ResultBinHourly)
        .where(
            *_conditions(ResultBinHourly, period_start, scope, None),
            ResultBinHourly.bin_id == bin_id,
        )
        .order_by(ResultBinHourly.hour_start)
    )
    return list(db.scalars(query))
