"""점검 요청 서비스(명세 4절 '필수 사용자 상세 기능'의 점검 요청, 8절 '점검 요청과 관리자 처리').

등록(R6·R7):
- 사용자가 담당 구역(K6)의 수거함에 사유(앞뒤 공백 제거 후 1~500자)를 붙여 요청한다. 상태는
  `received`, 결과·결과 사유·처리 시각은 비어 있고 version은 1이다. 등록을 이력(`CREATE`)에 남긴다.
  알림은 보내지 않는다(R7).
- 수거함마다 처리 중(received·reviewing) 요청은 1건이다. 누구의 요청이든 처리 중 요청이 있으면 409
  `INSPECTION_REQUEST_OPEN`이다.

동시성(로컬 MariaDB 12.3, REPEATABLE READ + `innodb_snapshot_isolation`):
- 검사용 조회(권한·담당 구역) 트랜잭션을 끝내고(rollback), 새 트랜잭션의 첫 문장으로 raw_bins의 그
  수거함 행을 잠근다(`SELECT … FOR UPDATE`). 같은 수거함의 등록은 여기서 줄을 서고, 뒤 요청은 앞
  요청이 커밋한 뒤에 처리 중 요청을 조회(이때 스냅숏이 생김)하므로 앞 요청을 보고 409가 된다.
- 잠금 충돌(교착·잠금 대기 초과)은 `retry_on_conflict`로 롤백하고 처음부터 다시 한다.
- 마지막 방어선으로 DB의 생성 열 `open_bin_id` 고유 제약이 처리 중 요청 2건을 막는다. 이 위반도
  409 `INSPECTION_REQUEST_OPEN`으로 답한다.
"""

import logging
import uuid
from datetime import datetime

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.db import retry_on_conflict
from app.core.errors import BadRequestError, ConflictError, ErrorCode
from app.core.ids import uuid7
from app.inspections import repository
from app.inspections.constants import (
    INITIAL_VERSION,
    InspectionAction,
    InspectionResult,
    InspectionStatus,
)
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.inspections.schemas import InspectionRequestCreate, InspectionRequestItem
from app.zones.scope import BIN_FIELD, UNKNOWN_BIN_MESSAGE
from app.zones.service import ZoneScope

logger = logging.getLogger(__name__)

OPEN_UNIQUE_CONSTRAINT = "uq_inspection_requests_open_bin_id"


def request_item(row: InspectionRequest) -> InspectionRequestItem:
    return InspectionRequestItem(
        request_id=row.id,
        bin_id=row.bin_id,
        reason=row.reason,
        status=InspectionStatus(row.status),
        result=InspectionResult(row.result) if row.result is not None else None,
        result_reason=row.result_reason,
        created_at=row.created_at,
        processed_at=row.processed_at,
    )


def my_requests(db: Session, member_id: uuid.UUID, bin_id: str) -> list[InspectionRequestItem]:
    """요청자 본인의 그 수거함 요청(최신순)."""
    return [request_item(row) for row in repository.member_requests(db, member_id, bin_id)]


def has_open_request(db: Session, bin_id: str) -> bool:
    return repository.has_open_request(db, bin_id)


def open_bin_ids(db: Session, bin_ids: list[str]) -> set[str]:
    return repository.open_bin_ids(db, bin_ids)


def _open_conflict() -> ConflictError:
    return ConflictError(code=ErrorCode.INSPECTION_REQUEST_OPEN)


def create_request(
    db: Session,
    *,
    member_id: uuid.UUID,
    scope: ZoneScope,
    body: InspectionRequestCreate,
    now: datetime,
) -> InspectionRequestItem:
    """점검 요청을 등록한다(커밋까지). `scope`는 요청자의 담당 구역(라우터가 매 요청 DB에서
    읽음)."""
    db.rollback()  # 검사용 조회 트랜잭션(스냅숏)을 끝낸다

    def write() -> InspectionRequestItem:
        zone_id = repository.lock_bin_zone(db, body.bin_id)
        if zone_id is None or not scope.allows(zone_id):
            db.rollback()  # 잡은 잠금을 바로 푼다
            raise BadRequestError(
                UNKNOWN_BIN_MESSAGE, code=ErrorCode.VALIDATION_ERROR, field=BIN_FIELD
            )
        if repository.has_open_request(db, body.bin_id):
            db.rollback()
            raise _open_conflict()
        request = InspectionRequest(
            id=uuid7(),
            bin_id=body.bin_id,
            zone_id=zone_id,
            requester_member_id=member_id,
            reason=body.reason,
            status=InspectionStatus.RECEIVED.value,
            result=None,
            result_reason=None,
            version=INITIAL_VERSION,
            created_at=now,
            updated_at=now,
        )
        repository.add_request(db, request)
        db.flush()  # ORM 관계가 없으므로 이력(외래 키)보다 요청을 먼저 INSERT한다
        repository.add_history(
            db,
            InspectionRequestHistory(
                request_id=request.id,
                actor_member_id=member_id,
                action=InspectionAction.CREATE.value,
                from_status=None,
                to_status=request.status,
                result=None,
                reason=request.reason,
                version=request.version,
                created_at=now,
            ),
        )
        db.commit()
        return request_item(request)

    try:
        item = retry_on_conflict(db, write, label="점검 요청 등록")
    except IntegrityError as exc:
        db.rollback()
        if OPEN_UNIQUE_CONSTRAINT not in str(exc.orig):
            raise
        # 처리 중 요청을 동시에 만든 다른 요청이 먼저 커밋했다(생성 열 고유 제약).
        raise _open_conflict() from None
    logger.info("점검 요청 등록: request=%s bin=%s", item.request_id, item.bin_id)
    return item
