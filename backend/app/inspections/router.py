"""점검 요청 등록 API(`POST /api/v1/bins/inspection-requests`, 명세 4절 '점검 요청', R6·R7).

사용자 영역 메뉴 `bins`의 create 실행권이 있어야 한다(관리자 역할은 영역이 달라 403). 대상 수거함은
매 요청 DB에서 읽은 담당 구역(K6·K10) 안이어야 한다. 관리자의 요청 처리(상태 변경)는
`app.inspections.admin_router`의 `PUT /api/v1/admin/requests/{request_id}/status`(⑧-2)이다.
"""

from typing import Annotated

from fastapi import APIRouter, Depends, status

from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import error_responses
from app.inspections import service
from app.inspections.schemas import InspectionRequestCreate, InspectionRequestItem
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.zones.service import get_zone_scope

router = APIRouter(prefix="/bins", tags=["inspection-requests"])

UserCanCreate = Annotated[Member, Depends(require_permission(MenuKey.BINS, Action.CREATE))]


@router.post(
    "/inspection-requests",
    status_code=status.HTTP_201_CREATED,
    response_model=InspectionRequestItem,
    summary="수거 점검 요청 등록",
    description=(
        "담당 구역 수거함에 점검 요청을 등록한다(status received, result·result_reason·"
        "processed_at null). reason은 앞뒤 공백 제거 후 1~500자(아니면 400 field reason), "
        "bin_id가 raw_bins에 없거나 담당 구역 밖이면 400(field bin_id). 같은 수거함에 처리 중"
        "(received·reviewing) 요청이 누구의 것이든 있으면 409 `INSPECTION_REQUEST_OPEN`"
        "(수거함당 1건). 알림은 보내지 않는다."
    ),
    responses=error_responses(400, 401, 403, 409),
)
def create_inspection_request(
    body: InspectionRequestCreate, member: UserCanCreate, db: DbSession, clock: ClockDep
) -> InspectionRequestItem:
    return service.create_request(
        db, member_id=member.id, scope=get_zone_scope(db, member), body=body, now=clock()
    )
