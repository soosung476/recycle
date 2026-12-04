"""관리자 조치 요청 조회 서비스(명세 '관리자 요청 처리와 권한 이력', 7.4절 R4, 8절, 스토리 ⑧-1).

- 목록: 상태·keyword(요청 대상 수거함의 bin_id·bin_name 부분 일치, ⑦-2 수거함 목록과 같은 조건)로
  거르고 created_at desc -> id desc로 고정 정렬한다. 관리자는 담당 구역 제한 없이 전체 요청을 본다.
- 상세: 목록 행 + 수거함 기준 정보(현재 raw_bins) + 최신 상태(가장 최근에 반영한 기간의 현재 결과
  행, 대시보드 filters의 default_period_start와 같은 규칙) + 처리 이력(오래된 것부터).
- 요청자·처리자·이력 작업자가 소프트 삭제된 회원이어도 값을 그대로 보여 준다.
상태 변경은 다음 스토리 ⑧-2이다.
"""

import uuid

from sqlalchemy.orm import Session

from app.bins import repository as bins_repository
from app.bins.schemas import BinInfo
from app.bins.service import excess_pct
from app.core.errors import ErrorCode, NotFoundError
from app.core.pagination import Page
from app.dashboard.service import latest_applied_period
from app.inspections import admin_repository as repository
from app.inspections.admin_repository import MemberInfo, RequestRow
from app.inspections.admin_schemas import (
    AdminInspectionHistoryItem,
    AdminInspectionLatest,
    AdminInspectionRequestDetail,
    AdminInspectionRequestItem,
    AdminInspectionRequestListRequest,
    MemberRef,
)
from app.inspections.constants import InspectionAction, InspectionResult, InspectionStatus
from app.results import current
from app.zones.service import ZoneScope


def _member(info: MemberInfo) -> MemberRef:
    return MemberRef(
        member_id=info.member_id, login_id=info.login_id, display_name=info.display_name
    )


def _result(value: str | None) -> InspectionResult | None:
    return None if value is None else InspectionResult(value)


def _item_fields(row: RequestRow) -> dict:
    request = row.request
    return {
        "request_id": request.id,
        "bin_id": request.bin_id,
        "bin_name": row.raw_bin.bin_name,
        "zone_id": request.zone_id,
        "zone_name": row.raw_bin.zone_name,
        "reason": request.reason,
        "status": InspectionStatus(request.status),
        "result": _result(request.result),
        "result_reason": request.result_reason,
        "requester": _member(row.requester),
        "created_at": request.created_at,
        "updated_at": request.updated_at,
        "processed_by": None if row.processed_by is None else _member(row.processed_by),
        "processed_at": request.processed_at,
        "version": request.version,
    }


def request_list(
    db: Session, request: AdminInspectionRequestListRequest
) -> Page[AdminInspectionRequestItem]:
    total = repository.count_requests(db, request.status, request.keyword)
    rows = repository.page_requests(
        db, request.status, request.keyword, offset=request.offset, limit=request.limit
    )
    items = [AdminInspectionRequestItem(**_item_fields(row)) for row in rows]
    return Page[AdminInspectionRequestItem].of(items, total=total, request=request)


def _latest(db: Session, scope: ZoneScope, bin_id: str) -> AdminInspectionLatest | None:
    """가장 최근에 반영한 기간의 현재 결과에서 그 수거함 행. 없으면 None."""
    period = latest_applied_period(current.active_results(db).periods)
    if period is None:
        return None
    row = bins_repository.latest_row(db, period.period_start, scope, bin_id)
    if row is None:
        return None
    return AdminInspectionLatest(
        period_start=row.period_start,
        period_end=row.period_end,
        fill_pct=None if row.fill_pct is None else float(row.fill_pct),
        excess_pct=excess_pct(row.fill_pct, row.threshold_pct),
        is_over_threshold=row.is_over_threshold,
        measured_at=row.measured_at,
        last_collected_at=row.last_collected_at,
    )


def request_detail(
    db: Session, scope: ZoneScope, request_id: uuid.UUID
) -> AdminInspectionRequestDetail:
    row = repository.find_request(db, request_id)
    if row is None:
        raise NotFoundError(code=ErrorCode.INSPECTION_REQUEST_NOT_FOUND)
    raw_bin = row.raw_bin
    return AdminInspectionRequestDetail(
        **_item_fields(row),
        bin=BinInfo(
            bin_id=raw_bin.bin_id,
            bin_name=raw_bin.bin_name,
            zone_id=raw_bin.zone_id,
            zone_name=raw_bin.zone_name,
            bin_type=raw_bin.bin_type,
            threshold_pct=float(raw_bin.threshold_pct),
        ),
        latest=_latest(db, scope, raw_bin.bin_id),
        history=[
            AdminInspectionHistoryItem(
                action=InspectionAction(entry.history.action),
                from_status=None
                if entry.history.from_status is None
                else InspectionStatus(entry.history.from_status),
                to_status=InspectionStatus(entry.history.to_status),
                result=_result(entry.history.result),
                reason=entry.history.reason,
                version=entry.history.version,
                actor=_member(entry.actor),
                created_at=entry.history.created_at,
            )
            for entry in repository.request_history(db, request_id)
        ],
    )
