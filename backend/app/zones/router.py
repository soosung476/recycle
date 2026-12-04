"""구역 목록 API(`GET /api/v1/admin/zones`).

`app.api`가 관리자 3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 메뉴 권한
없이 관리자 3역할이면 쓴다(담당 구역 배정 화면·필터의 선택지).
"""

from fastapi import APIRouter

from app.core.db import DbSession
from app.core.errors import error_responses
from app.zones import service
from app.zones.schemas import ZoneListResponse

router = APIRouter(prefix="/zones", tags=["admin-zones"])


@router.get(
    "",
    response_model=ZoneListResponse,
    summary="구역 목록(raw_bins의 zone_id·zone_name·수거함 수, zone_id 순)",
    responses=error_responses(401, 403),
)
def list_zones(db: DbSession) -> ZoneListResponse:
    return service.list_zones(db)
