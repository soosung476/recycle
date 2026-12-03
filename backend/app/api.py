"""모든 API 라우터를 `/api/v1` 아래에 모은다.

기능 라우터는 여기서 include한다. 관리자 API는 이후 `/api/v1/admin/*`에 둔다. 예:
    admin_router = APIRouter(prefix="/admin")
    admin_router.include_router(admin_members_router)
    api_router.include_router(admin_router)
"""

from fastapi import APIRouter

from app.auth.router import router as auth_router
from app.core.errors import error_responses
from app.health.router import router as health_router
from app.me.router import router as me_router

API_PREFIX = "/api/v1"

api_router = APIRouter(prefix=API_PREFIX, responses=error_responses(500))
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(me_router)
