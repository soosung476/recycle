"""관리자 조치 요청 관리 API(`/api/v1/admin/requests`, 명세 '관리자 요청 처리와 권한 이력',
스토리 ⑧-1 목록·상세, ⑧-2 상태 변경).

`app.api`가 관리자 3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 각 API는
메뉴 `admin_requests`의 실행권(조회 read, 상태 변경 status)을 매 요청 DB에서 읽어 검사한다(K10).
관리자는 담당 구역 제한 없이 전체 요청을 본다.

API: 목록 `POST /list`, 상세 `GET /{request_id}`, 상태 변경 `PUT /{request_id}/status`.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path

from app.core.clock import ClockDep
from app.core.db import DbSession
from app.core.errors import error_responses
from app.core.pagination import Page
from app.inspections import admin_service as service
from app.inspections.admin_schemas import (
    AdminInspectionRequestDetail,
    AdminInspectionRequestItem,
    AdminInspectionRequestListRequest,
    AdminInspectionStatusChange,
    InspectionRequestConflictResponse,
)
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.zones.service import get_zone_scope

router = APIRouter(prefix="/requests", tags=["admin-requests"])

CanRead = Annotated[Member, Depends(require_permission(MenuKey.ADMIN_REQUESTS, Action.READ))]
CanChangeStatus = Annotated[
    Member, Depends(require_permission(MenuKey.ADMIN_REQUESTS, Action.STATUS))
]
RequestIdPath = Annotated[
    uuid.UUID,
    Path(
        description="점검 요청 ID(UUID). 형식이 틀리면 400(field request_id), 없으면 404 "
        "`INSPECTION_REQUEST_NOT_FOUND`"
    ),
]


@router.post(
    "/list",
    response_model=Page[AdminInspectionRequestItem],
    summary="조치 요청 목록(상태·수거함 검색, 페이지)",
    description=(
        "전체 구역의 점검 요청. status(received·reviewing·done·on_hold, null이면 전체)와 keyword"
        "(요청 대상 수거함 bin_id·bin_name 부분 일치, 대소문자 무시, %·_는 문자 그대로, 앞뒤 공백 "
        "제거 후 빈 값이면 조건 없음, 50자 이하)로 거른다. 정렬은 created_at desc -> request id "
        "desc 고정. page 1~100000, size 1~100. zone_id는 요청 당시 구역, bin_name·zone_name은 "
        "raw_bins 값. 요청자·처리자가 삭제된 회원이어도 값을 그대로 준다. 입력 오류는 400 "
        "`VALIDATION_ERROR`(field status·keyword·page·size, 알 수 없는 필드)."
    ),
    responses=error_responses(400, 401, 403),
)
def read_request_list(
    body: AdminInspectionRequestListRequest, member: CanRead, db: DbSession
) -> Page[AdminInspectionRequestItem]:
    return service.request_list(db, body)


@router.get(
    "/{request_id}",
    response_model=AdminInspectionRequestDetail,
    summary="조치 요청 상세(수거함 기준 정보·최신 상태·처리 이력)",
    description=(
        "목록 행 필드 + bin(현재 raw_bins 값) + latest(가장 최근에 반영한 기간 = 대시보드 "
        "filters의 default_period_start의 현재 결과에서 이 수거함 최신 상태 행, period_start·"
        "period_end 포함. "
        "현재 결과가 없거나 그 기간 결과에 수거함 행이 없으면 null, 미확인 수거함은 객체 안 수치가 "
        "null, excess_pct = fill_pct − threshold_pct) + history(요청 이력, created_at asc -> id "
        "asc, 사용자 등록 CREATE 포함). request_id가 UUID가 아니면 400 `VALIDATION_ERROR`(field "
        "request_id), 없으면 404 `INSPECTION_REQUEST_NOT_FOUND`."
    ),
    responses=error_responses(400, 401, 403, 404),
)
def read_request_detail(
    request_id: RequestIdPath, member: CanRead, db: DbSession
) -> AdminInspectionRequestDetail:
    return service.request_detail(db, get_zone_scope(db, member), request_id)


STATUS_CHANGE_RESPONSES: dict[int | str, dict[str, Any]] = {
    **error_responses(400, 401, 403, 404),
    409: {
        "model": InspectionRequestConflictResponse,
        "description": "version 불일치(`INSPECTION_VERSION_CONFLICT`) 또는 허용되지 않는 전환"
        "(`INSPECTION_INVALID_TRANSITION`). `current`는 판정 시점 DB의 현재 요청",
    },
}


@router.put(
    "/{request_id}/status",
    response_model=AdminInspectionRequestDetail,
    summary="조치 요청 상태 변경(결과·사유·처리자 기록, version 검사)",
    description=(
        "허용 전환은 received -> reviewing, reviewing -> done|on_hold뿐이다(done·on_hold는 마지막 "
        "상태). done·on_hold에는 result(collection_needed·site_check_needed·on_hold 중 아무거나)와 "
        "result_reason(앞뒤 공백 제거 후 1~500자)이 필수, reviewing에는 둘 다 null이다. 성공하면 "
        "version이 1 오르고 processed_by = 작업 관리자, processed_at = 지금으로 기록하며 이력"
        "(STATUS_CHANGE)을 남기고 바뀐 뒤의 상세를 준다. 판정 순서: 입력 오류 400 "
        "`VALIDATION_ERROR`(field status·result·result_reason·version·request_id, 알 수 없는 "
        "필드) -> 없는 요청 404 `INSPECTION_REQUEST_NOT_FOUND` -> 본문 version이 DB와 다르면 409 "
        "`INSPECTION_VERSION_CONFLICT` -> 허용되지 않는 전환 409 `INSPECTION_INVALID_TRANSITION`. "
        "두 409 본문은 {code, message, current}이고 current는 DB의 현재 요청(목록 행 형태)이다. "
        "오류면 아무것도 바뀌지 않는다. done·on_hold가 되면 같은 수거함에 새 요청을 등록할 수 있다."
    ),
    responses=STATUS_CHANGE_RESPONSES,
)
def change_request_status(
    request_id: RequestIdPath,
    body: AdminInspectionStatusChange,
    member: CanChangeStatus,
    db: DbSession,
    clock: ClockDep,
) -> AdminInspectionRequestDetail:
    return service.change_status(
        db,
        scope=get_zone_scope(db, member),
        request_id=request_id,
        actor_id=member.id,
        body=body,
        now=clock(),
    )
