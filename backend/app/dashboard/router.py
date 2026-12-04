"""대시보드 API(명세 4절 대시보드, 7.4절).

두 경로의 요청·응답 형태는 같고 데이터 범위만 다르다(K6). 범위는 매 요청 DB에서 읽는다(K10).

- 사용자 `router`(`/api/v1/dashboard`, 메뉴 `dashboard` read): `app.api`가 `api_router`에 붙인다.
  사용자 영역 메뉴라 관리자 역할은 권한 검사에서 403이다. 데이터는 배정된 담당 구역만.
- 관리자 `admin_router`(`/api/v1/admin/dashboard`, 메뉴 `admin_dashboard` read): `app.api`가 관리자
  3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 데이터는 전체.

API: 필터 `GET /filters`, 요약 `POST /summary`, 선택 수거함의 시간대별 평균 적재율
`POST /bin-hourly`.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.core.db import DbSession
from app.core.errors import error_responses
from app.dashboard import service
from app.dashboard.schemas import (
    DashboardBinHourlyRequest,
    DashboardBinHourlyResponse,
    DashboardFiltersResponse,
    DashboardSummaryRequest,
    DashboardSummaryResponse,
)
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.zones.service import get_zone_scope

router = APIRouter(prefix="/dashboard", tags=["dashboard"])
admin_router = APIRouter(prefix="/dashboard", tags=["admin-dashboard"])

UserCanRead = Annotated[Member, Depends(require_permission(MenuKey.DASHBOARD, Action.READ))]
AdminCanRead = Annotated[Member, Depends(require_permission(MenuKey.ADMIN_DASHBOARD, Action.READ))]

_FILTERS_SUMMARY = "대시보드 필터(데이터 범위·구역·현재 결과가 있는 기간·기본 기간)"
_FILTERS_DESCRIPTION = (
    "periods는 현재 결과가 있는 기간(period_start 내림차순, uploaded_at은 그 기간 현재 두 파일 중 "
    "늦은 업로드 시각). default_period_start는 가장 최근에 반영한 기간(같은 반영 시각이면 "
    "period_start가 늦은 기간)이고 현재 결과가 없으면 null."
)
_SUMMARY_SUMMARY = "대시보드 요약(KPI 2개·구역별 상세·구역별 초과 건수·수거함 목록)"
_SUMMARY_DESCRIPTION = (
    "`period_start`(KST, 정시) 기간의 현재 결과. 형식 위반은 400 `INVALID_DATETIME`, 정시가 "
    "아니면 400 `VALIDATION_ERROR`(field period_start). zone_id가 raw_bins에 없거나 범위 밖이면 "
    "400 `VALIDATION_ERROR`(field zone_id). 범위의 최신 상태 행이 없으면 result null. "
    "over_bin_count는 is_over_threshold = 1, unknown_bin_count는 미확인(null) 수거함 수, "
    "measurement_count·over_count는 시간대 집계의 합, over_rate_pct = over_count / "
    "measurement_count × 100(반올림 없음, 관측이 없으면 null)."
)
_BIN_HOURLY_SUMMARY = "선택 수거함의 시간대별 평균 적재율(차트)"
_BIN_HOURLY_DESCRIPTION = (
    "수거함 정보는 raw_bins, points는 그 기간 현재 시간대 집계 행(hour_start 순, 관측 없는 "
    "시간대는 없음, 현재 결과가 없으면 []). bin_id가 raw_bins에 없거나 범위 밖이면 400 "
    "`VALIDATION_ERROR`(field bin_id). period_start 오류는 summary와 같다."
)


# ---- 사용자(담당 구역) ----


@router.get(
    "/filters",
    response_model=DashboardFiltersResponse,
    summary=_FILTERS_SUMMARY,
    description=_FILTERS_DESCRIPTION + " 구역은 배정된 담당 구역(없으면 [])이다.",
    responses=error_responses(401, 403),
)
def read_filters(member: UserCanRead, db: DbSession) -> DashboardFiltersResponse:
    return service.filters(db, get_zone_scope(db, member))


@router.post(
    "/summary",
    response_model=DashboardSummaryResponse,
    summary=_SUMMARY_SUMMARY,
    description=_SUMMARY_DESCRIPTION + " 담당 구역의 행만 쓴다.",
    responses=error_responses(400, 401, 403),
)
def read_summary(
    body: DashboardSummaryRequest, member: UserCanRead, db: DbSession
) -> DashboardSummaryResponse:
    return service.summary(db, get_zone_scope(db, member), body)


@router.post(
    "/bin-hourly",
    response_model=DashboardBinHourlyResponse,
    summary=_BIN_HOURLY_SUMMARY,
    description=_BIN_HOURLY_DESCRIPTION + " 담당 구역의 수거함만.",
    responses=error_responses(400, 401, 403),
)
def read_bin_hourly(
    body: DashboardBinHourlyRequest, member: UserCanRead, db: DbSession
) -> DashboardBinHourlyResponse:
    return service.bin_hourly(db, get_zone_scope(db, member), body)


# ---- 관리자(전체) ----


@admin_router.get(
    "/filters",
    response_model=DashboardFiltersResponse,
    summary=_FILTERS_SUMMARY,
    description=_FILTERS_DESCRIPTION + " 구역은 raw_bins의 전체 구역이다.",
    responses=error_responses(401, 403),
)
def read_admin_filters(member: AdminCanRead, db: DbSession) -> DashboardFiltersResponse:
    return service.filters(db, get_zone_scope(db, member))


@admin_router.post(
    "/summary",
    response_model=DashboardSummaryResponse,
    summary=_SUMMARY_SUMMARY,
    description=_SUMMARY_DESCRIPTION + " 전체 구역의 행을 쓴다.",
    responses=error_responses(400, 401, 403),
)
def read_admin_summary(
    body: DashboardSummaryRequest, member: AdminCanRead, db: DbSession
) -> DashboardSummaryResponse:
    return service.summary(db, get_zone_scope(db, member), body)


@admin_router.post(
    "/bin-hourly",
    response_model=DashboardBinHourlyResponse,
    summary=_BIN_HOURLY_SUMMARY,
    description=_BIN_HOURLY_DESCRIPTION,
    responses=error_responses(400, 401, 403),
)
def read_admin_bin_hourly(
    body: DashboardBinHourlyRequest, member: AdminCanRead, db: DbSession
) -> DashboardBinHourlyResponse:
    return service.bin_hourly(db, get_zone_scope(db, member), body)
