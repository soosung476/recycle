"""관리자 조치 요청 조회 서비스(명세 '관리자 요청 처리와 권한 이력', 7.4절 R4, 8절, 스토리 ⑧-1).

- 목록: 상태·keyword(요청 대상 수거함의 bin_id·bin_name 부분 일치, ⑦-2 수거함 목록과 같은 조건)로
  거르고 created_at desc -> id desc로 고정 정렬한다. 관리자는 담당 구역 제한 없이 전체 요청을 본다.
- 상세: 목록 행 + 수거함 기준 정보(현재 raw_bins) + 최신 상태(가장 최근에 반영한 기간의 현재 결과
  행, 대시보드 filters의 default_period_start와 같은 규칙) + 처리 이력(오래된 것부터).
- 요청자·처리자·이력 작업자가 소프트 삭제된 회원이어도 값을 그대로 보여 준다.

상태 변경(⑧-2, B6):
- 허용 전환은 `constants.ALLOWED_TRANSITIONS`(received -> reviewing, reviewing -> done|on_hold)
  뿐이다. 판정 순서는 본문·path 400(스키마) -> 없는 요청 404 -> version 불일치 409
  `INSPECTION_VERSION_CONFLICT` -> 허용되지 않는 전환 409 `INSPECTION_INVALID_TRANSITION`이고, 두
  409는 판정 시점 DB의 현재 요청(목록 행 형태)을 `current`로 준다. 오류면 아무것도 바꾸지 않는다.
- 성공하면 한 트랜잭션에서 status·result·result_reason(검토 중이면 둘 다 NULL)을 바꾸고 version을
  1 올리며 updated_at·processed_at = 지금, processed_by = 작업 관리자로 쓴다(바꿀 때마다 갱신).
  같은 트랜잭션에서 이력(`STATUS_CHANGE`)을 남긴다. 완료·보류는 처리 중이 아니므로(생성 열
  `open_bin_id` NULL) 같은 수거함에 새 요청을 등록할 수 있다.
- 동시성(로컬 MariaDB 12.3, REPEATABLE READ + `innodb_snapshot_isolation`, ⑦-2 등록과 같은 방식):
  권한 검사용 조회 트랜잭션을 끝내고(rollback) 새 트랜잭션의 첫 문장으로 요청 행을 잠근다
  (`SELECT … FOR UPDATE`). 같은 요청의 변경은 여기서 줄을 서고, 뒤 요청은 앞 요청이 커밋한 값을
  읽으므로 version 불일치 409와 앞 요청의 결과(`current`)를 받는다. 잠금 충돌(교착·잠금 대기 초과·
  스냅숏 뒤에 바뀐 행)은 `retry_on_conflict`로 롤백하고 처음부터 다시 한다.
"""

import logging
import uuid
from datetime import datetime

from sqlalchemy.orm import Session

from app.bins import repository as bins_repository
from app.bins.schemas import BinInfo
from app.bins.service import excess_pct
from app.core.db import retry_on_conflict
from app.core.errors import ConflictError, ErrorCode, NotFoundError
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
    AdminInspectionStatusChange,
    MemberRef,
)
from app.inspections.constants import (
    InspectionAction,
    InspectionResult,
    InspectionStatus,
    is_allowed_transition,
)
from app.inspections.models import InspectionRequestHistory
from app.results import current
from app.zones.service import ZoneScope

logger = logging.getLogger(__name__)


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


def _not_found() -> NotFoundError:
    return NotFoundError(code=ErrorCode.INSPECTION_REQUEST_NOT_FOUND)


def request_detail(
    db: Session, scope: ZoneScope, request_id: uuid.UUID
) -> AdminInspectionRequestDetail:
    row = repository.find_request(db, request_id)
    if row is None:
        raise _not_found()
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


def _conflict(db: Session, code: ErrorCode, request_id: uuid.UUID) -> ConflictError:
    """판정 시점(잠근 트랜잭션 안) DB의 현재 요청을 `current`로 담은 409. 트랜잭션은 롤백한다."""
    row = repository.find_request(db, request_id)
    assert row is not None  # 잠근 행이므로 있다
    current_item = AdminInspectionRequestItem(**_item_fields(row))
    db.rollback()  # 잡은 잠금을 바로 푼다
    return ConflictError(code=code, extra={"current": current_item.model_dump(mode="json")})


def change_status(
    db: Session,
    *,
    scope: ZoneScope,
    request_id: uuid.UUID,
    actor_id: uuid.UUID,
    body: AdminInspectionStatusChange,
    now: datetime,
) -> AdminInspectionRequestDetail:
    """요청 상태를 바꾸고(커밋까지) 바뀐 뒤의 상세를 돌려준다. `scope`는 상세의 latest용
    (관리자는 전체 구역)."""
    db.rollback()  # 검사용 조회 트랜잭션(스냅숏)을 끝낸다
    target = body.target_status

    def write() -> InspectionStatus:
        request = repository.lock_request(db, request_id)
        if request is None:
            db.rollback()
            raise _not_found()
        if request.version != body.version:
            raise _conflict(db, ErrorCode.INSPECTION_VERSION_CONFLICT, request_id)
        from_status = InspectionStatus(request.status)
        if not is_allowed_transition(from_status, target):
            raise _conflict(db, ErrorCode.INSPECTION_INVALID_TRANSITION, request_id)
        result = None if body.result is None else body.result.value
        request.status = target.value
        request.result = result
        request.result_reason = body.result_reason
        request.version += 1
        request.updated_at = now
        request.processed_at = now
        request.processed_by_member_id = actor_id
        repository.add_history(
            db,
            InspectionRequestHistory(
                request_id=request.id,
                actor_member_id=actor_id,
                action=InspectionAction.STATUS_CHANGE.value,
                from_status=from_status.value,
                to_status=target.value,
                result=result,
                reason=body.result_reason,
                version=request.version,
                created_at=now,
            ),
        )
        db.commit()
        return from_status

    from_status = retry_on_conflict(db, write, label="점검 요청 상태 변경")
    logger.info(
        "점검 요청 상태 변경: request=%s %s -> %s", request_id, from_status.value, target.value
    )
    return request_detail(db, scope, request_id)
