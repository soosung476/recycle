"""모든 API 라우터를 `/api/v1` 아래에 모은다.

기능 라우터는 여기서 include한다. 관리자 API는 `admin_router`(`/api/v1/admin/*`)에 붙인다. 예:
    admin_router.include_router(admin_members_router)
"""

from fastapi import APIRouter

from app.auth.router import admin_router as admin_auth_router
from app.auth.router import router as auth_router
from app.core.errors import error_responses
from app.health.router import router as health_router
from app.me.router import router as me_router

API_PREFIX = "/api/v1"
ADMIN_PREFIX = "/admin"

admin_router = APIRouter(prefix=ADMIN_PREFIX)
admin_router.include_router(admin_auth_router)

api_router = APIRouter(prefix=API_PREFIX, responses=error_responses(500))
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(me_router)
api_router.include_router(admin_router)
