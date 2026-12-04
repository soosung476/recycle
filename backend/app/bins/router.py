"""수거함 목록·상세 API(`/api/v1/bins`·`/api/v1/admin/bins`, 명세 4절 목록·상세, K6).

두 경로의 요청·응답 형태는 같고 데이터 범위만 다르다. 범위는 매 요청 DB에서 읽는다(K10).

- 사용자 `router`(`/api/v1/bins`, 메뉴 `bins` read): `app.api`가 `api_router`에 붙인다. 사용자 영역
  메뉴라 관리자 역할은 권한 검사에서 403이다. 데이터는 배정된 담당 구역만.
- 관리자 `admin_router`(`/api/v1/admin/bins`, 메뉴 `admin_bins` read): `app.api`가 관리자 3역할 전용
  라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 데이터는 전체.

API: 필터 `GET /filters`, 목록 `POST /list`, 상세 `POST /detail`. 점검 요청 등록은
`app.inspections.router`(`POST /api/v1/bins/inspection-requests`)다.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.bins import service
from app.bins.schemas import (
    BinDetailRequest,
    BinDetailResponse,
    BinFiltersResponse,
    BinListRequest,
    BinListResponse,
)
from app.core.db import DbSession
from app.core.errors import error_responses
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.zones.service import get_zone_scope

router = APIRouter(prefix="/bins", tags=["bins"])
admin_router = APIRouter(prefix="/bins", tags=["admin-bins"])

UserCanRead = Annotated[Member, Depends(require_permission(MenuKey.BINS, Action.READ))]
AdminCanRead = Annotated[Member, Depends(require_permission(MenuKey.ADMIN_BINS, Action.READ))]

_FILTERS_SUMMARY = "수거함 목록 필터(데이터 범위·구역·현재 결과가 있는 기간·기본 기간·유형)"
_FILTERS_DESCRIPTION = (
    "대시보드 filters와 같은 필드에 bin_types(범위 안 수거함 유형, 문자열 오름차순)를 더한다."
)
_LIST_SUMMARY = "수거함 목록(수거 권장·전체·미확인 탭, 검색·정렬·페이지)"
_LIST_DESCRIPTION = (
    "`period_start`(KST, 정시) 기간의 현재 최신 상태 행. 탭: recommended = is_over_threshold 1"
    "(정렬 excess_pct desc -> fill_pct desc -> bin_id asc 고정), all = 0·1(status over·normal로 "
    "좁힘), unknown = null(정렬 키 bin_id·bin_name·zone·last_collected_at만, 그 밖은 400 field "
    "sort). sort null이면 bin_id asc, NULL 값은 방향과 무관하게 맨 뒤, 동점은 bin_id asc. counts는 "
    "범위·zone_id·bin_type·keyword 조건의 탭별 건수. page가 마지막 쪽보다 크면 마지막 쪽으로 보정. "
    "범위·zone_id·bin_type 조건의 행이 없으면 result null. 형식 위반은 400 `INVALID_DATETIME`, "
    "그 밖의 입력 오류는 400 `VALIDATION_ERROR`(field period_start·zone_id·bin_type·tab·status·"
    "keyword·sort·page·size)."
)
_DETAIL_SUMMARY = "수거함 상세(기준 정보·최신 상태·시간대 추이·점검 요청)"
_DETAIL_DESCRIPTION = (
    "bin은 raw_bins(master) 값, latest는 그 기간 현재 최신 상태 행(없으면 null, 미확인 수거함은 "
    "값이 null), points는 그 기간 현재 시간대 집계 행(hour_start 순, 없으면 []). inspection."
    "has_open_request는 누구의 것이든 처리 중 요청이 있음. bin_id가 raw_bins에 없거나 범위 밖이면 "
    "404 `BIN_NOT_FOUND`(두 경우 같은 응답)."
)


# ---- 사용자(담당 구역) ----


@router.get(
    "/filters",
    response_model=BinFiltersResponse,
    summary=_FILTERS_SUMMARY,
    description=_FILTERS_DESCRIPTION + " 구역·유형은 배정된 담당 구역 안이다.",
    responses=error_responses(401, 403),
)
def read_filters(member: UserCanRead, db: DbSession) -> BinFiltersResponse:
    return service.filters(db, get_zone_scope(db, member))


@router.post(
    "/list",
    response_model=BinListResponse,
    summary=_LIST_SUMMARY,
    description=_LIST_DESCRIPTION + " 담당 구역의 행만 쓴다.",
    responses=error_responses(400, 401, 403),
)
def read_list(body: BinListRequest, member: UserCanRead, db: DbSession) -> BinListResponse:
    return service.bin_list(db, get_zone_scope(db, member), body)


@router.post(
    "/detail",
    response_model=BinDetailResponse,
    summary=_DETAIL_SUMMARY,
    description=_DETAIL_DESCRIPTION + " my_requests는 본인의 이 수거함 요청(최신순).",
    responses=error_responses(400, 401, 403, 404),
)
def read_detail(body: BinDetailRequest, member: UserCanRead, db: DbSession) -> BinDetailResponse:
    return service.detail(db, get_zone_scope(db, member), body, requester_id=member.id)


# ---- 관리자(전체) ----


@admin_router.get(
    "/filters",
    response_model=BinFiltersResponse,
    summary=_FILTERS_SUMMARY,
    description=_FILTERS_DESCRIPTION + " 전체 구역이다.",
    responses=error_responses(401, 403),
)
def read_admin_filters(member: AdminCanRead, db: DbSession) -> BinFiltersResponse:
    return service.filters(db, get_zone_scope(db, member))


@admin_router.post(
    "/list",
    response_model=BinListResponse,
    summary=_LIST_SUMMARY,
    description=_LIST_DESCRIPTION + " 전체 구역의 행을 쓴다.",
    responses=error_responses(400, 401, 403),
)
def read_admin_list(body: BinListRequest, member: AdminCanRead, db: DbSession) -> BinListResponse:
    return service.bin_list(db, get_zone_scope(db, member), body)


@admin_router.post(
    "/detail",
    response_model=BinDetailResponse,
    summary=_DETAIL_SUMMARY,
    description=_DETAIL_DESCRIPTION + " my_requests는 항상 []이다.",
    responses=error_responses(400, 401, 403, 404),
)
def read_admin_detail(
    body: BinDetailRequest, member: AdminCanRead, db: DbSession
) -> BinDetailResponse:
    return service.detail(db, get_zone_scope(db, member), body, requester_id=None)
