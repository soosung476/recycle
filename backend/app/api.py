"""모든 API 라우터를 `/api/v1` 아래에 모은다.

기능 라우터는 여기서 include한다. 관리자 API(`/api/v1/admin/*`)는 두 갈래다.
- `admin_router`: 공개 관리자 API(관리자 로그인 `POST /api/v1/admin/auth/login`)만 직접 붙인다.
- `admin_protected_router`: 그 밖의 모든 관리자 API. 라우터 단위로 `require_admin_role`을 걸어
  관리자 3역할만 통과하고 `USER`는 403이다(G4). 각 API는 여기에 더해
  `require_permission(<메뉴>, <기능>)`으로 메뉴 권한을 검사한다. 예:
    admin_protected_router.include_router(admin_members_router)
admin_protected_router.include_router(admin_raw_data_router)
admin_protected_router.include_router(admin_zones_router)
admin_protected_router.include_router(admin_results_router)
admin_protected_router.include_router(admin_requests_router)

사용자 기능 API(예: 대시보드 `/api/v1/dashboard`, 수거함 `/api/v1/bins`)는 `api_router`에 직접
붙이고, 각 API가 사용자 영역 메뉴의 `require_permission`으로 검사한다(관리자 역할은 영역이
달라 403).
"""

from fastapi import APIRouter, Depends

from app.admin_members.router import router as admin_members_router
from app.auth.router import admin_router as admin_auth_router
from app.auth.router import router as auth_router
from app.bins.router import admin_router as admin_bins_router
from app.bins.router import router as bins_router
from app.core.errors import error_responses
from app.dashboard.router import admin_router as admin_dashboard_router
from app.dashboard.router import router as dashboard_router
from app.health.router import router as health_router
from app.inspections.admin_router import router as admin_requests_router
from app.inspections.router import router as inspections_router
from app.me.router import router as me_router
from app.permissions.dependencies import require_admin_role
from app.permissions.router import admin_menus_router
from app.permissions.router import admin_router as admin_permissions_router
from app.permissions.router import router as permissions_router
from app.raw_data.router import router as admin_raw_data_router
from app.results.router import router as admin_results_router
from app.zones.router import router as admin_zones_router

API_PREFIX = "/api/v1"
ADMIN_PREFIX = "/admin"

admin_protected_router = APIRouter(dependencies=[Depends(require_admin_role)])
admin_protected_router.include_router(admin_permissions_router)
admin_protected_router.include_router(admin_menus_router)
admin_protected_router.include_router(admin_members_router)
admin_protected_router.include_router(admin_raw_data_router)
admin_protected_router.include_router(admin_zones_router)
admin_protected_router.include_router(admin_results_router)
admin_protected_router.include_router(admin_dashboard_router)
admin_protected_router.include_router(admin_bins_router)
admin_protected_router.include_router(admin_requests_router)

admin_router = APIRouter(prefix=ADMIN_PREFIX)
admin_router.include_router(admin_auth_router)
admin_router.include_router(admin_protected_router)

api_router = APIRouter(prefix=API_PREFIX, responses=error_responses(500))
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(permissions_router)
api_router.include_router(me_router)
api_router.include_router(dashboard_router)
api_router.include_router(bins_router)
api_router.include_router(inspections_router)
api_router.include_router(admin_router)
