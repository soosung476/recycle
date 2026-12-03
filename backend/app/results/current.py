"""현재 결과 조회(명세 5절 '전처리 결과 관리', 7.3절 '반영 결과'): 기간별 현재 파일 정보와 반영된
집계 행 검색.

- 현재 결과: 기간마다 현재 파일(결과 종류별 1개)의 이름·업로드 시각만 보여 준다. 이전 업로드의 목록·
  파일 열기·다운로드는 제공하지 않는다.
- 집계 행 검색: 그 기간의 반영된 행(= 현재 결과의 행)을 결과 헤더 열 그대로 준다. zone_id·bin_id는
  정확히 일치(이진 콜레이션), 정렬은 zone_id -> bin_id(-> hour_start). 수치는 JSON 수이고 미확인
  값은 null이다(0으로 바꾸지 않음). 현재 결과가 없는 기간은 빈 목록이다.
"""

from collections.abc import Sequence
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement
from sqlalchemy.orm import Session

from app.core.pagination import Page
from app.results import repository
from app.results.constants import RESULT_TYPE_ORDER, FileFormat, ResultType
from app.results.models import ResultBinHourly, ResultBinLatest
from app.results.schemas import (
    ActiveResultFile,
    ActiveResultPeriod,
    ActiveResultsResponse,
    BinHourlyItem,
    BinLatestItem,
    ResultRowSearchRequest,
)


def active_results(db: Session) -> ActiveResultsResponse:
    """현재 결과가 있는 기간(시작 최신순)과 그 기간의 현재 파일 두 개."""
    periods = repository.active_periods(db)
    upload_ids = [
        upload_id
        for active in periods
        for upload_id in repository.active_upload_ids(active).values()
    ]
    uploads = repository.uploads_by_ids(db, upload_ids)
    items: list[ActiveResultPeriod] = []
    for active in periods:
        ids = repository.active_upload_ids(active)
        current = [uploads[ids[result_type]] for result_type in RESULT_TYPE_ORDER]
        items.append(
            ActiveResultPeriod(
                period_start=active.period_start,
                period_end=active.period_end,
                applied_at=active.applied_at,
                uploaded_at=max(upload.uploaded_at for upload in current),
                files=[
                    ActiveResultFile(
                        result_type=ResultType(upload.result_type),
                        pin_name=upload.pin_name,
                        file_name=upload.file_name,
                        file_format=FileFormat(upload.file_format),
                        uploaded_at=upload.uploaded_at,
                        row_count=upload.row_count,
                    )
                    for upload in current
                ],
            )
        )
    return ActiveResultsResponse(periods=items)


def _number(value: Decimal | None) -> float | None:
    return None if value is None else float(value)


def _conditions(model: Any, request: ResultRowSearchRequest) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = [model.period_start == request.period_start]
    if request.zone_id is not None:
        conditions.append(model.zone_id == request.zone_id)
    if request.bin_id is not None:
        conditions.append(model.bin_id == request.bin_id)
    return conditions


def _latest_item(row: ResultBinLatest) -> BinLatestItem:
    threshold = _number(row.threshold_pct)
    assert threshold is not None
    return BinLatestItem(
        period_start=row.period_start,
        period_end=row.period_end,
        zone_id=row.zone_id,
        zone_name=row.zone_name,
        bin_id=row.bin_id,
        bin_name=row.bin_name,
        bin_type=row.bin_type,
        measured_at=row.measured_at,
        last_collected_at=row.last_collected_at,
        fill_pct=_number(row.fill_pct),
        threshold_pct=threshold,
        is_over_threshold=row.is_over_threshold,
    )


def _hourly_item(row: ResultBinHourly) -> BinHourlyItem:
    average = _number(row.avg_fill_pct)
    assert average is not None
    return BinHourlyItem(
        period_start=row.period_start,
        period_end=row.period_end,
        zone_id=row.zone_id,
        zone_name=row.zone_name,
        bin_id=row.bin_id,
        bin_name=row.bin_name,
        hour_start=row.hour_start,
        measurement_count=row.measurement_count,
        over_count=row.over_count,
        avg_fill_pct=average,
    )


def search_bin_latest(db: Session, request: ResultRowSearchRequest) -> Page[BinLatestItem]:
    order: Sequence[Any] = (ResultBinLatest.zone_id, ResultBinLatest.bin_id)
    found = repository.search_result_rows(
        db,
        ResultBinLatest,
        _conditions(ResultBinLatest, request),
        order,
        offset=request.offset,
        limit=request.limit,
    )
    return Page.of([_latest_item(row) for row in found.rows], total=found.total, request=request)


def search_bin_hourly(db: Session, request: ResultRowSearchRequest) -> Page[BinHourlyItem]:
    order: Sequence[Any] = (
        ResultBinHourly.zone_id,
        ResultBinHourly.bin_id,
        ResultBinHourly.hour_start,
    )
    found = repository.search_result_rows(
        db,
        ResultBinHourly,
        _conditions(ResultBinHourly, request),
        order,
        offset=request.offset,
        limit=request.limit,
    )
    return Page.of([_hourly_item(row) for row in found.rows], total=found.total, request=request)
