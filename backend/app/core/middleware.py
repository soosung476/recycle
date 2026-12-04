"""요청 문맥 미들웨어: 추적 ID·접근 로그, 출처 검사, 처리되지 않은 예외의 500 변환.

순서(바깥 -> 안): `RequestContextMiddleware`(추적 ID·접근 로그) -> `CORSMiddleware`
-> `OriginCheckMiddleware`(상태 변경 요청의 출처 검사) -> `UnhandledErrorMiddleware`(500 변환)
-> 라우터.

- `RequestContextMiddleware`는 CORS보다 바깥에 있어, CORS가 직접 답하는 사전 요청(OPTIONS,
  허용되지 않은 출처의 400 포함)까지 모든 요청에 추적 ID를 만든다. 추적 ID는 로그 문맥
  (`trace_id_var`)과 응답 헤더 `X-Trace-Id`에 넣고, 접근 로그는 메서드·경로·상태·처리 시간만
  남긴다(쿼리 문자열·클라이언트 IP는 남기지 않음).
- `UnhandledErrorMiddleware`는 CORS 안쪽에 있어, 500 응답에도 CORS 헤더가 붙는다. 처리되지 않은
  예외는 로그에 상세(추적 포함)를 남기고, 응답에는 `{code: "INTERNAL_ERROR", message, trace_id}`만
  준다(예외 메시지·스택·SQL 없음).
- `OriginCheckMiddleware`(명세 7.1 'CSRF 방어', A14)는 CSRF 토큰 대신 `POST`·`PUT`·`PATCH`·
  `DELETE` 요청의 `Origin` 헤더를 허용 출처(`CORS_ALLOW_ORIGINS`)와 비교해, 다르면 라우터에 닿기
  전에 403 `ORIGIN_NOT_ALLOWED`로 거부한다. `Origin`이 없는 요청(비브라우저 도구)은 통과한다.
  CORS 안쪽에 두어 허용 출처의 거부 응답에도 CORS 헤더가 붙는다.
"""

import logging
import time
from collections.abc import Iterable

from starlette.datastructures import Headers, MutableHeaders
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


STATE_CHANGING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


class OriginCheckMiddleware:
    """상태를 바꾸는 요청의 `Origin`이 허용 출처가 아니면 403 `ORIGIN_NOT_ALLOWED`."""

    def __init__(self, app: ASGIApp, allowed_origins: Iterable[str]) -> None:
        self.app = app
        self.allowed_origins = frozenset(allowed_origins)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["method"] in STATE_CHANGING_METHODS:
            origin = Headers(scope=scope).get("origin")
            if origin is not None and origin not in self.allowed_origins:
                access_logger.info(
                    "허용되지 않은 출처의 요청 거부: %s %s", scope["method"], scope["path"]
                )
                response = error_response(ErrorCode.ORIGIN_NOT_ALLOWED)
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)
