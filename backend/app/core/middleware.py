"""요청 문맥 미들웨어: 추적 ID·접근 로그와 처리되지 않은 예외의 500 변환.

순서(바깥 -> 안): `RequestContextMiddleware`(추적 ID·접근 로그) -> `CORSMiddleware`
-> `UnhandledErrorMiddleware`(500 변환) -> 라우터.

- `RequestContextMiddleware`는 CORS보다 바깥에 있어, CORS가 직접 답하는 사전 요청(OPTIONS,
  허용되지 않은 출처의 400 포함)까지 모든 요청에 추적 ID를 만든다. 추적 ID는 로그 문맥
  (`trace_id_var`)과 응답 헤더 `X-Trace-Id`에 넣고, 접근 로그는 메서드·경로·상태·처리 시간만
  남긴다(쿼리 문자열·클라이언트 IP는 남기지 않음).
- `UnhandledErrorMiddleware`는 CORS 안쪽에 있어, 500 응답에도 CORS 헤더가 붙는다. 처리되지 않은
  예외는 로그에 상세(추적 포함)를 남기고, 응답에는 `{code: "INTERNAL_ERROR", message, trace_id}`만
  준다(예외 메시지·스택·SQL 없음).
"""

import logging
import time

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errors import ErrorCode, error_response
from app.core.log import new_trace_id, trace_id_var

TRACE_ID_HEADER = "X-Trace-Id"

access_logger = logging.getLogger("app.access")
error_logger = logging.getLogger("app.error")


class RequestContextMiddleware:
    """가장 바깥 미들웨어. 요청마다 추적 ID를 만들고 응답 헤더·접근 로그에 남긴다."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        trace_id = new_trace_id()
        token = trace_id_var.set(trace_id)
        started = time.perf_counter()
        status_code = 500

        async def send_with_trace_id(message: Message) -> None:
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
                MutableHeaders(scope=message)[TRACE_ID_HEADER] = trace_id
            await send(message)

        try:
            await self.app(scope, receive, send_with_trace_id)
        finally:
            elapsed_ms = (time.perf_counter() - started) * 1000
            access_logger.info(
                "%s %s -> %d (%.1fms)", scope["method"], scope["path"], status_code, elapsed_ms
            )
            trace_id_var.reset(token)


class UnhandledErrorMiddleware:
    """CORS 안쪽 미들웨어. 처리되지 않은 예외를 500 오류 계약 응답으로 바꾼다."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def send_tracking_start(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, send_tracking_start)
        except Exception:
            error_logger.exception("처리되지 않은 예외: %s %s", scope["method"], scope["path"])
            if response_started:
                raise
            response = error_response(ErrorCode.INTERNAL_ERROR, trace_id=trace_id_var.get())
            await response(scope, receive, send)
