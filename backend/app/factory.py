"""FastAPI 앱 조립: 설정·로깅·미들웨어(추적 ID·CORS·출처 검사)·오류 처리기·라우터·스케줄러."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import api_router
from app.core.config import Settings, get_settings
from app.core.errors import install_error_handlers
from app.core.log import setup_logging
from app.core.middleware import (
    TRACE_ID_HEADER,
    OriginCheckMiddleware,
    RequestContextMiddleware,
    UnhandledErrorMiddleware,
)
from app.core.openapi import ErrorContractFastAPI
from app.core.scheduler import shutdown_scheduler, start_scheduler
from app.jobs import register_jobs

CORS_ALLOW_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
CORS_ALLOW_HEADERS = ["Accept", "Accept-Language", "Content-Language", "Content-Type"]
# Retry-After: 업로드 요청 횟수 제한(429)에서 다시 시도할 때까지 남은 초
CORS_EXPOSE_HEADERS = [TRACE_ID_HEADER, "Content-Disposition", "Retry-After"]


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    setup_logging(settings.log_file, settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.scheduler = start_scheduler(settings.scheduler_enabled, register_jobs)
        try:
            yield
        finally:
            shutdown_scheduler(app.state.scheduler)

    app = ErrorContractFastAPI(
        title="재활용 수거함 수거 우선순위 API",
        version="0.1.0",
        lifespan=lifespan,
    )
    install_error_handlers(app)

    # 나중에 추가한 미들웨어가 바깥쪽이다(바깥 -> 안: 추적 ID -> CORS -> 출처 검사 -> 500 변환).
    # 추적 ID·접근 로그를 CORS 바깥에 두어 CORS가 직접 답하는 사전 요청에도 추적 ID가 붙고,
    # 출처 검사·500 변환을 CORS 안쪽에 두어 그 응답에도 CORS 헤더가 붙는다.
    app.add_middleware(UnhandledErrorMiddleware)
    app.add_middleware(OriginCheckMiddleware, allowed_origins=settings.cors_allow_origins)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_allow_origins,
        allow_credentials=True,
        allow_methods=CORS_ALLOW_METHODS,
        allow_headers=CORS_ALLOW_HEADERS,
        expose_headers=CORS_EXPOSE_HEADERS,
    )
    app.add_middleware(RequestContextMiddleware)

    app.include_router(api_router)
    return app
