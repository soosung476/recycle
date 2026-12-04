"""대시보드 서비스(명세 4절 대시보드·'화면 표시 기준', 7.3절 '조회 화면에서 기준 시작 시각 사용',
7.4절, 7.5절, 8절 '대시보드·차트·목록').

사용자 경로와 관리자 경로가 같은 함수를 부르고 범위(`ZoneScope`)만 다르다. 관리자는 전체, 사용자는
배정된 담당 구역이고 담당 밖 구역·수거함 정보는 어떤 응답에도 넣지 않는다(K6). 범위는 라우터가 매
요청 `get_zone_scope`로 DB에서 읽는다(K10).

지표 정의(7.5절):
- bin_count: 범위 안 최신 상태(bin_latest) 행 수
- over_bin_count: 그중 is_over_threshold = 1인 행 수(KPI 1, 현재 경보 기준을 넘은 수거함 수)
- unknown_bin_count: is_over_threshold가 비어 있는(미확인) 행 수. 미확인은 0이나 정상으로 세지
  않는다
- measurement_count·over_count: 범위 안 시간대 집계(bin_hourly) 행의 합(over_count가 KPI 2)
- over_rate_pct: over_count / measurement_count × 100(반올림하지 않음, measurement_count가 0이면
  null)
구역별 값은 같은 정의를 구역마다 적용하므로 구역 합계가 전체 값과 같다.
"""

from collections.abc import Iterable
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.dashboard import repository
from app.dashboard.repository import LatestBinRow, ZoneHourlyTotal
from app.dashboard.schemas import (
    DashboardBin,
    DashboardBinHourlyRequest,
    DashboardBinHourlyResponse,
    DashboardBinInfo,
    DashboardFile,
    DashboardFiltersResponse,
    DashboardHourlyPoint,
    DashboardPeriod,
    DashboardScope,
    DashboardSummaryRequest,
    DashboardSummaryResponse,
    DashboardSummaryResult,
    DashboardZone,
    DashboardZoneSummary,
)
from app.results import current
from app.results import repository as results_repository
from app.results.constants import RESULT_TYPE_ORDER
from app.results.models import ResultActivePeriod
from app.results.schemas import ActiveResultPeriod
from app.zones import scope as zone_scope
from app.zones.service import ZoneScope

# ---- 필터 ----


def latest_applied_period(periods: Iterable[ActiveResultPeriod]) -> ActiveResultPeriod | None:
    """가장 최근에 반영한 기간(applied_at이 가장 늦은, 같으면 period_start가 늦은 기간). 없으면
    None. filters의 default_period_start와 관리자 조치 요청 상세(⑧-1)의 latest가 같이 쓴다."""
    return max(periods, key=lambda p: (p.applied_at, p.period_start), default=None)


def filters(db: Session, scope: ZoneScope) -> DashboardFiltersResponse:
    periods = current.active_results(db).periods
    latest = latest_applied_period(periods)
    return DashboardFiltersResponse(
        scope=DashboardScope.ALL if scope.all_zones else DashboardScope.ASSIGNED,
        zones=[
            DashboardZone(zone_id=row.zone_id, zone_name=row.zone_name)
            for row in zone_scope.scoped_zones(db, scope)
        ],
        periods=[
            DashboardPeriod(
                period_start=period.period_start,
                period_end=period.period_end,
                uploaded_at=period.uploaded_at,
            )
            for period in periods
        ],
        default_period_start=latest.period_start if latest is not None else None,
    )


# ---- 요약 ----


def over_rate_pct(over_count: int, measurement_count: int) -> float | None:
    """초과 관측률(%). 관측이 없으면 None(0으로 바꾸지 않음)."""
    if measurement_count == 0:
        return None
    return over_count / measurement_count * 100


@dataclass
class _Totals:
    zone_name: str
    bin_count: int = 0
    over_bin_count: int = 0
    unknown_bin_count: int = 0
    measurement_count: int = 0
    over_count: int = 0

    def add_bin(self, row: LatestBinRow) -> None:
        self.bin_count += 1
        if row.is_over_threshold is None:
            self.unknown_bin_count += 1
        elif row.is_over_threshold == 1:
            self.over_bin_count += 1

    def add_hourly(self, total: ZoneHourlyTotal) -> None:
        self.measurement_count += total.measurement_count
        self.over_count += total.over_count

    def zone_summary(self, zone_id: str) -> DashboardZoneSummary:
        return DashboardZoneSummary(
            zone_id=zone_id,
            zone_name=self.zone_name,
            bin_count=self.bin_count,
            over_bin_count=self.over_bin_count,
            unknown_bin_count=self.unknown_bin_count,
            measurement_count=self.measurement_count,
            over_count=self.over_count,
            over_rate_pct=over_rate_pct(self.over_count, self.measurement_count),
        )


def _zone_totals(
    bins: Iterable[LatestBinRow], hourly: Iterable[ZoneHourlyTotal]
) -> dict[str, _Totals]:
    """구역별 값. 구역 이름은 최신 상태 행의 이름(그 구역 행이 시간대 집계에만 있으면 그 이름)."""
    zones: dict[str, _Totals] = {}
    for row in bins:
        zones.setdefault(row.zone_id, _Totals(zone_name=row.zone_name)).add_bin(row)
    for total in hourly:
        zones.setdefault(total.zone_id, _Totals(zone_name=total.zone_name)).add_hourly(total)
    return dict(sorted(zones.items()))


def current_files(db: Session, active: ResultActivePeriod) -> list[DashboardFile]:
    """그 기간의 현재 파일(bin_latest, bin_hourly 순)."""
    upload_ids = results_repository.active_upload_ids(active)
    uploads = results_repository.uploads_by_ids(db, list(upload_ids.values()))
    return [
        DashboardFile(
            result_type=result_type,
            file_name=uploads[upload_ids[result_type]].file_name,
            uploaded_at=uploads[upload_ids[result_type]].uploaded_at,
        )
        for result_type in RESULT_TYPE_ORDER
    ]


def _summary_result(
    db: Session, scope: ZoneScope, request: DashboardSummaryRequest
) -> DashboardSummaryResult | None:
    """범위의 최신 상태 행이 없으면(현재 결과가 없는 기간 포함) None."""
    active = results_repository.find_active_period(db, request.period_start)
    if active is None:
        return None
    bins = repository.latest_bins(db, request.period_start, scope, request.zone_id)
    if not bins:
        return None
    hourly = repository.hourly_totals_by_zone(db, request.period_start, scope, request.zone_id)
    zones = _zone_totals(bins, hourly)
    measurement_count = sum(zone.measurement_count for zone in zones.values())
    over_count = sum(zone.over_count for zone in zones.values())
    return DashboardSummaryResult(
        files=current_files(db, active),
        bin_count=sum(zone.bin_count for zone in zones.values()),
        over_bin_count=sum(zone.over_bin_count for zone in zones.values()),
        unknown_bin_count=sum(zone.unknown_bin_count for zone in zones.values()),
        measurement_count=measurement_count,
        over_count=over_count,
        over_rate_pct=over_rate_pct(over_count, measurement_count),
        zones=[totals.zone_summary(zone_id) for zone_id, totals in zones.items()],
        bins=[
            DashboardBin(
                bin_id=row.bin_id,
                bin_name=row.bin_name,
                zone_id=row.zone_id,
                zone_name=row.zone_name,
                threshold_pct=float(row.threshold_pct),
            )
            for row in bins
        ],
    )


def summary(
    db: Session, scope: ZoneScope, request: DashboardSummaryRequest
) -> DashboardSummaryResponse:
    if request.zone_id is not None:
        zone_scope.require_zone(db, scope, request.zone_id)
    return DashboardSummaryResponse(
        period_start=request.period_start,
        period_end=request.period_end,
        result=_summary_result(db, scope, request),
    )


# ---- 선택 수거함의 시간대별 평균 적재율 ----


def bin_hourly(
    db: Session, scope: ZoneScope, request: DashboardBinHourlyRequest
) -> DashboardBinHourlyResponse:
    found = zone_scope.require_bin(db, scope, request.bin_id)
    active = results_repository.find_active_period(db, request.period_start)
    rows = (
        repository.bin_hourly_rows(db, request.period_start, scope, found.bin_id)
        if active is not None
        else []
    )
    return DashboardBinHourlyResponse(
        period_start=request.period_start,
        period_end=request.period_end,
        bin=DashboardBinInfo(
            bin_id=found.bin_id,
            bin_name=found.bin_name,
            zone_id=found.zone_id,
            zone_name=found.zone_name,
            threshold_pct=float(found.threshold_pct),
        ),
        points=[
            DashboardHourlyPoint(
                hour_start=row.hour_start,
                measurement_count=row.measurement_count,
                over_count=row.over_count,
                avg_fill_pct=float(row.avg_fill_pct),
            )
            for row in rows
        ],
    )
