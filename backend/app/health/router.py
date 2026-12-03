from fastapi import APIRouter

from app.core.db import DbSession
from app.core.errors import error_responses
from app.health import service
from app.health.schemas import HealthResponse

router = APIRouter(tags=["health"])


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="헬스체크(DB SELECT 1)",
    responses=error_responses(503),
)
def get_health(db: DbSession) -> HealthResponse:
    return service.check_health(db)
