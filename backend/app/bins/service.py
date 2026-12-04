"""수거함 목록·상세 서비스(명세 4절 '목록 화면'·'필수 사용자 상세 기능', '화면 표시 기준'의 R1·R8,
7.4절, 7.5절, 8절 '대시보드·차트·목록').

사용자 경로와 관리자 경로가 같은 함수를 부르고 범위(`ZoneScope`)만 다르다. 관리자는 전체, 사용자는
배정된 담당 구역이고 담당 밖 구역·수거함 정보는 어떤 응답에도 넣지 않는다(K6). 범위는 라우터가 매
요청 `get_zone_scope`로 DB에서 읽는다(K10).

탭(R1·R8):
- recommended(수거 권장): is_over_threshold = 1만. 정렬은 excess_pct desc -> fill_pct desc ->
  bin_id asc로 고정(요청 sort 무시).
- all(전체): is_over_threshold 0·1(미확인 제외). status over면 1만, normal이면 0만.
- unknown(미확인): is_over_threshold NULL만. 정렬 키는 bin_id·bin_name·zone·last_collected_at만.
그 밖의 탭은 sort(null이면 bin_id asc)를 따르고 NULL 값은 방향과 무관하게 맨 뒤, 동점은 bin_id asc.
counts는 탭·status·정렬·페이지를 뺀 조건(범위·zone_id·bin_type·keyword)의 탭별 건수다.
"""

import math
import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import UnaryExpression

from app.bins import repository
from app.bins.repository import LatestFilter, TabCounts
from app.bins.schemas import (
    BinDetailRequest,
    BinDetailResponse,
    BinFiltersResponse,
    BinInfo,
    BinInspection,
    BinLatestState,
    BinListRequest,
    BinListResponse,
    BinListResult,
    BinRow,
    BinSortKey,
    BinStatusFilter,
    BinTab,
    BinTabCounts,
    SortDirection,
)
from app.core.errors import BadRequestError, ErrorCode, NotFoundError
from app.dashboard import repository as dashboard_repository
from app.dashboard import service as dashboard_service
from app.dashboard.schemas import DashboardHourlyPoint
from app.inspections import service as inspections_service
from app.raw_data.models import RawBin
from app.results import repository as results_repository
from app.results.models import ResultBinLatest
from app.zones import scope as zone_scope
from app.zones.service import ZoneScope

BIN_TYPE_FIELD = "bin_type"
UNKNOWN_BIN_TYPE_MESSAGE = "조회할 수 없는 수거함 유형입니다."


# ---- 필터 ----


def filters(db: Session, scope: ZoneScope) -> BinFiltersResponse:
    base = dashboard_service.filters(db, scope)
    return BinFiltersResponse(**base.model_dump(), bin_types=repository.bin_types(db, scope))


# ---- 목록 ----


def excess_pct(fill_pct: Decimal | None, threshold_pct: Decimal) -> float | None:
    """fill_pct − threshold_pct(DECIMAL로 빼서 오차 없이). 미확인이면 None."""
    return None if fill_pct is None else float(fill_pct - threshold_pct)


def _float(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def bin_info(raw_bin: RawBin) -> BinInfo:
    """수거함 기준 정보(raw_bins 행)의 응답 값. 수거함 상세와 관리자 조치 요청 상세가 함께 쓴다."""
    return BinInfo(
        bin_id=raw_bin.bin_id,
        bin_name=raw_bin.bin_name,
        zone_id=raw_bin.zone_id,
        zone_name=raw_bin.zone_name,
        bin_type=raw_bin.bin_type,
        threshold_pct=float(raw_bin.threshold_pct),
    )


def latest_state_fields(row: ResultBinLatest) -> dict[str, Any]:
    """최신 상태 행의 `BinLatestState` 필드 값(미확인 수거함은 수치가 None). 수거함 상세와 관리자
    조치 요청 상세가 함께 쓴다."""
    return {
        "fill_pct": _float(row.fill_pct),
        "excess_pct": excess_pct(row.fill_pct, row.threshold_pct),
        "is_over_threshold": row.is_over_threshold,
        "measured_at": row.measured_at,
        "last_collected_at": row.last_collected_at,
    }


def _tab_condition(request: BinListRequest) -> ColumnElement[bool]:
    over = ResultBinLatest.is_over_threshold
    if request.tab is BinTab.RECOMMENDED:
        return over == 1
    if request.tab is BinTab.UNKNOWN:
        return over.is_(None)
    if request.status is BinStatusFilter.OVER:
        return over == 1
    if request.status is BinStatusFilter.NORMAL:
        return over == 0
    return over.is_not(None)


def _tab_total(request: BinListRequest, counts: TabCounts) -> int:
    if request.tab is BinTab.RECOMMENDED:
        return counts.recommended
    if request.tab is BinTab.UNKNOWN:
        return counts.unknown
    if request.status is BinStatusFilter.OVER:
        return counts.over
    if request.status is BinStatusFilter.NORMAL:
        return counts.normal
    return counts.all


def _ordering(request: BinListRequest) -> list[ColumnElement | UnaryExpression]:
    if request.tab is BinTab.RECOMMENDED:
        return repository.RECOMMENDED_ORDER
    if request.sort is None:
        return repository.order_by_columns(BinSortKey.BIN_ID.value, False)
    return repository.order_by_columns(
        request.sort.key.value, request.sort.direction is SortDirection.DESC
    )


def _bin_row(row: ResultBinLatest, open_bins: set[str]) -> BinRow:
    return BinRow(
        bin_id=row.bin_id,
        bin_name=row.bin_name,
        zone_id=row.zone_id,
        zone_name=row.zone_name,
        bin_type=row.bin_type,
        fill_pct=_float(row.fill_pct),
        threshold_pct=float(row.threshold_pct),
        excess_pct=excess_pct(row.fill_pct, row.threshold_pct),
        is_over_threshold=row.is_over_threshold,
        measured_at=row.measured_at,
        last_collected_at=row.last_collected_at,
        has_open_request=row.bin_id in open_bins,
    )


def _require_bin_type(db: Session, scope: ZoneScope, bin_type: str) -> None:
    if bin_type not in repository.bin_types(db, scope):
        raise BadRequestError(
            UNKNOWN_BIN_TYPE_MESSAGE, code=ErrorCode.VALIDATION_ERROR, field=BIN_TYPE_FIELD
        )


def _list_result(db: Session, scope: ZoneScope, request: BinListRequest) -> BinListResult | None:
    """범위·zone_id·bin_type 조건의 최신 상태 행이 없으면(현재 결과 없는 기간 포함) None."""
    active = results_repository.find_active_period(db, request.period_start)
    if active is None:
        return None
    where = LatestFilter(
        period_start=request.period_start,
        scope=scope,
        zone_id=request.zone_id,
        bin_type=request.bin_type,
        keyword=request.keyword,
    )
    if not repository.has_rows(db, where):
        return None
    counts = repository.tab_counts(db, where)
    total = _tab_total(request, counts)
    last_page = max(1, math.ceil(total / request.size))
    page = min(request.page, last_page)
    rows = repository.page_rows(
        db,
        where,
        _tab_condition(request),
        _ordering(request),
        offset=(page - 1) * request.size,
        limit=request.size,
    )
    open_bins = inspections_service.open_bin_ids(db, [row.bin_id for row in rows])
    return BinListResult(
        files=dashboard_service.current_files(db, active),
        counts=BinTabCounts(recommended=counts.recommended, all=counts.all, unknown=counts.unknown),
        items=[_bin_row(row, open_bins) for row in rows],
        total=total,
        page=page,
        size=request.size,
    )


def bin_list(db: Session, scope: ZoneScope, request: BinListRequest) -> BinListResponse:
    if request.zone_id is not None:
        zone_scope.require_zone(db, scope, request.zone_id)
    if request.bin_type is not None:
        _require_bin_type(db, scope, request.bin_type)
    return BinListResponse(
        period_start=request.period_start,
        period_end=request.period_end,
        result=_list_result(db, scope, request),
    )


# ---- 상세 ----


def detail(
    db: Session,
    scope: ZoneScope,
    request: BinDetailRequest,
    *,
    requester_id: uuid.UUID | None,
) -> BinDetailResponse:
    """`requester_id`가 있으면(사용자 경로) 그 회원의 이 수거함 요청을 my_requests로 준다. 관리자
    경로는 None(my_requests는 항상 [])."""
    found = repository.find_raw_bin(db, request.bin_id)
    if found is None or not scope.allows(found.zone_id):
        # 없는 수거함과 담당 밖 수거함은 같은 응답(존재를 드러내지 않음, K6)
        raise NotFoundError(code=ErrorCode.BIN_NOT_FOUND)
    active = results_repository.find_active_period(db, request.period_start)
    latest = (
        repository.latest_row(db, request.period_start, scope, found.bin_id)
        if active is not None
        else None
    )
    hourly = (
        dashboard_repository.bin_hourly_rows(db, request.period_start, scope, found.bin_id)
        if active is not None
        else []
    )
    return BinDetailResponse(
        period_start=request.period_start,
        period_end=request.period_end,
        bin=bin_info(found),
        latest=None if latest is None else BinLatestState(**latest_state_fields(latest)),
        files=dashboard_service.current_files(db, active) if active is not None else [],
        points=[
            DashboardHourlyPoint(
                hour_start=row.hour_start,
                measurement_count=row.measurement_count,
                over_count=row.over_count,
                avg_fill_pct=float(row.avg_fill_pct),
            )
            for row in hourly
        ],
        inspection=BinInspection(
            has_open_request=inspections_service.has_open_request(db, found.bin_id),
            my_requests=inspections_service.my_requests(db, requester_id, found.bin_id)
            if requester_id is not None
            else [],
        ),
    )
