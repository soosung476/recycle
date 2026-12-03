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
"""

from fastapi import APIRouter, Depends

from app.admin_members.router import router as admin_members_router
from app.auth.router import admin_router as admin_auth_router
from app.auth.router import router as auth_router
from app.core.errors import error_responses
from app.health.router import router as health_router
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

admin_router = APIRouter(prefix=ADMIN_PREFIX)
admin_router.include_router(admin_auth_router)
admin_router.include_router(admin_protected_router)

api_router = APIRouter(prefix=API_PREFIX, responses=error_responses(500))
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(permissions_router)
api_router.include_router(me_router)
api_router.include_router(admin_router)
