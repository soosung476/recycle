"""점검 요청 저장소."""

import uuid
from collections.abc import Iterable

from sqlalchemy import exists, select
from sqlalchemy.orm import Session

from app.inspections.constants import OPEN_STATUSES
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.raw_data.models import RawBin

_OPEN = [status.value for status in OPEN_STATUSES]


def lock_bin_zone(db: Session, bin_id: str) -> str | None:
    """raw_bins의 수거함 행을 잠그고(`FOR UPDATE`) 그 구역을 돌려준다. 없으면 None."""
    query = select(RawBin.zone_id).where(RawBin.bin_id == bin_id).with_for_update()
    return db.scalar(query)


def has_open_request(db: Session, bin_id: str) -> bool:
    """그 수거함에 누구의 것이든 처리 중(received·reviewing) 요청이 있는지."""
    query = select(
        exists().where(InspectionRequest.bin_id == bin_id, InspectionRequest.status.in_(_OPEN))
    )
    return bool(db.scalar(query))


def open_bin_ids(db: Session, bin_ids: Iterable[str]) -> set[str]:
    """`bin_ids` 중 처리 중 요청이 있는 수거함."""
    wanted = set(bin_ids)
    if not wanted:
        return set()
    query = (
        select(InspectionRequest.bin_id)
        .where(InspectionRequest.bin_id.in_(wanted), InspectionRequest.status.in_(_OPEN))
        .distinct()
    )
    return set(db.scalars(query))


def member_requests(db: Session, member_id: uuid.UUID, bin_id: str) -> list[InspectionRequest]:
    """요청자 본인의 그 수거함 요청(최신순: 생성 시각 -> ID 내림차순)."""
    query = (
        select(InspectionRequest)
        .where(
            InspectionRequest.requester_member_id == member_id,
            InspectionRequest.bin_id == bin_id,
        )
        .order_by(InspectionRequest.created_at.desc(), InspectionRequest.id.desc())
    )
    return list(db.scalars(query))


def add_request(db: Session, request: InspectionRequest) -> None:
    db.add(request)


def add_history(db: Session, history: InspectionRequestHistory) -> None:
    db.add(history)
