"""별도 데이터 관리 API(`/api/v1/admin/raw-data`, 메뉴 `admin_raw_data`).

`app.api`가 관리자 3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙이고, 모든 API가
`require_permission(admin_raw_data, read)`로 조회권을 매 요청 확인한다(회수하면 403).

- 파일 목록 `GET /files`: 세 파일 종류의 헤더·행 수·적재 기록
- 파일별 행 검색 `POST /bins/search`·`/measurements/search`·`/collections/search`
"""

from fastapi import APIRouter, Depends

from app.core.db import DbSession
from app.core.errors import error_responses
from app.core.pagination import Page
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.raw_data import service
from app.raw_data.schemas import (
    RawBinItem,
    RawBinSearchRequest,
    RawCollectionItem,
    RawCollectionSearchRequest,
    RawDataFilesResponse,
    RawMeasurementItem,
    RawMeasurementSearchRequest,
)

router = APIRouter(
    prefix="/raw-data",
    tags=["admin-raw-data"],
    dependencies=[Depends(require_permission(MenuKey.ADMIN_RAW_DATA, Action.READ))],
)


@router.get(
    "/files",
    response_model=RawDataFilesResponse,
    summary="원본 파일 목록(종류별 테이블·CSV 헤더·행 수·마지막 적재 시각·적재 기록)",
    responses=error_responses(401, 403),
)
def list_files(db: DbSession) -> RawDataFilesResponse:
    return service.list_files(db)


@router.post(
    "/bins/search",
    response_model=Page[RawBinItem],
    summary="master 원본 검색(적재 시각 기간·헤더 조건, bin_id 오름차순)",
    responses=error_responses(400, 401, 403),
)
def search_bins(body: RawBinSearchRequest, db: DbSession) -> Page[RawBinItem]:
    return service.search_bins(db, body)


@router.post(
    "/measurements/search",
    response_model=Page[RawMeasurementItem],
    summary="측정 원본 검색(측정 시각 기간·헤더 조건, 측정 시각 최신순)",
    responses=error_responses(400, 401, 403),
)
def search_measurements(
    body: RawMeasurementSearchRequest, db: DbSession
) -> Page[RawMeasurementItem]:
    return service.search_measurements(db, body)


@router.post(
    "/collections/search",
    response_model=Page[RawCollectionItem],
    summary="수거 원본 검색(수거 시각 기간·헤더 조건, 수거 시각 최신순)",
    responses=error_responses(400, 401, 403),
)
def search_collections(body: RawCollectionSearchRequest, db: DbSession) -> Page[RawCollectionItem]:
    return service.search_collections(db, body)
