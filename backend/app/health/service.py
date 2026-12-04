import logging

from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.errors import ServiceUnavailableError
from app.health import repository
from app.health.schemas import HealthResponse

logger = logging.getLogger(__name__)


def check_health(db: Session) -> HealthResponse:
    try:
        result = repository.select_one(db)
    except SQLAlchemyError as exc:
        # SQL·접속 정보가 담길 수 있는 예외 메시지는 남기지 않고 유형만 남긴다.
        logger.warning("헬스체크 DB 확인 실패: %s", type(exc).__name__)
        raise ServiceUnavailableError() from exc
    return HealthResponse(status="ok", database="ok", db_result=result)
