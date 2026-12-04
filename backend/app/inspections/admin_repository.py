"""관리자 조치 요청 저장소(스토리 ⑧-1 조회, ⑧-2 상태 변경).

요청 행에 수거함 기준 정보(raw_bins: bin_name·zone_name)와 요청자·처리자 회원(소프트 삭제 포함)을
붙여 읽는다. 관리자는 담당 구역 제한 없이 전체 요청을 본다. 상태 변경은 요청 행을 잠가 읽는다.
"""

import uuid
from dataclasses import dataclass

from sqlalchemy import ColumnElement, Select, func, select
from sqlalchemy.orm import Session, aliased

from app.bins.repository import keyword_condition
from app.inspections.constants import InspectionStatus
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from app.members.models import Member
from app.raw_data.models import RawBin

R = InspectionRequest
H = InspectionRequestHistory


@dataclass(frozen=True)
class MemberInfo:
    member_id: uuid.UUID
    login_id: str
    display_name: str


@dataclass(frozen=True)
class RequestRow:
    request: InspectionRequest
    raw_bin: RawBin  # 요청 대상 수거함의 기준 정보(bin_id 외래 키, 원본 행은 지우지 않음)
    requester: MemberInfo
    processed_by: MemberInfo | None


@dataclass(frozen=True)
class HistoryRow:
    history: InspectionRequestHistory
    actor: MemberInfo


def _conditions(status: InspectionStatus | None, keyword: str | None) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = []
    if status is not None:
        conditions.append(R.status == status.value)
    if keyword is not None:
        conditions.append(keyword_condition(RawBin.bin_id, RawBin.bin_name, keyword))
    return conditions


def _row_query() -> Select:
    requester = aliased(Member)
    processor = aliased(Member)
    return (
        select(
            R,
            RawBin,
            requester.id,
            requester.login_id,
            requester.display_name,
            processor.id,
            processor.login_id,
            processor.display_name,
        )
        .join(RawBin, RawBin.bin_id == R.bin_id)
        .join(requester, requester.id == R.requester_member_id)
        .outerjoin(processor, processor.id == R.processed_by_member_id)
    )


def _request_row(row: tuple) -> RequestRow:
    request, raw_bin, rid, rlogin, rname, pid, plogin, pname = row
    return RequestRow(
        request=request,
        raw_bin=raw_bin,
        requester=MemberInfo(rid, rlogin, rname),
        processed_by=None if pid is None else MemberInfo(pid, plogin, pname),
    )


def count_requests(db: Session, status: InspectionStatus | None, keyword: str | None) -> int:
    query = (
        select(func.count())
        .select_from(R)
        .join(RawBin, RawBin.bin_id == R.bin_id)
        .where(*_conditions(status, keyword))
    )
    return int(db.scalar(query) or 0)


def page_requests(
    db: Session,
    status: InspectionStatus | None,
    keyword: str | None,
    *,
    offset: int,
    limit: int,
) -> list[RequestRow]:
    """조건의 요청(created_at desc -> id desc)."""
    query = (
        _row_query()
        .where(*_conditions(status, keyword))
        .order_by(R.created_at.desc(), R.id.desc())
        .offset(offset)
        .limit(limit)
    )
    return [_request_row(tuple(row)) for row in db.execute(query).all()]


def find_request(db: Session, request_id: uuid.UUID) -> RequestRow | None:
    row = db.execute(_row_query().where(R.id == request_id)).first()
    return None if row is None else _request_row(tuple(row))


def request_history(db: Session, request_id: uuid.UUID) -> list[HistoryRow]:
    """요청 이력(오래된 것부터: created_at asc -> id asc)과 작업자."""
    actor = aliased(Member)
    query = (
        select(H, actor.id, actor.login_id, actor.display_name)
        .join(actor, actor.id == H.actor_member_id)
        .where(H.request_id == request_id)
        .order_by(H.created_at.asc(), H.id.asc())
    )
    return [
        HistoryRow(history=history, actor=MemberInfo(mid, login_id, name))
        for history, mid, login_id, name in db.execute(query).all()
    ]


def lock_request(db: Session, request_id: uuid.UUID) -> InspectionRequest | None:
    """요청 행을 잠그고(`SELECT … FOR UPDATE`) 최신 커밋 값으로 돌려준다. 없으면 None."""
    query = (
        select(R)
        .where(R.id == request_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return db.scalar(query)


def add_history(db: Session, history: InspectionRequestHistory) -> None:
    db.add(history)
