import logging
import re
from pathlib import Path

import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient

from app.core.config import get_settings

ALLOWED = "http://localhost:5173"
EVIL = "http://evil.example"
TRACE_ID = re.compile(r"[0-9a-f]{32}")

router = APIRouter(prefix="/api/v1/_test")


@router.get("/cors-boom")
def cors_boom() -> None:
    raise RuntimeError("internal detail")


def _log_lines_for(trace_id: str) -> list[str]:
    for handler in logging.getLogger().handlers:
        handler.flush()
    content = Path(get_settings().log_file).read_text(encoding="utf-8")
    return [line for line in content.splitlines() if f"[{trace_id}]" in line]


def _preflight(client: TestClient, origin: str):
    return client.options(
        "/api/v1/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )


def test_preflight_from_frontend_origin_is_allowed_with_credentials(client: TestClient) -> None:
    response = _preflight(client, ALLOWED)

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ALLOWED
    assert response.headers["access-control-allow-credentials"] == "true"
    methods = response.headers["access-control-allow-methods"]
    assert "*" not in methods and "POST" in methods
    assert "*" not in response.headers["access-control-allow-headers"]


@pytest.mark.parametrize(
    ("path", "method"),
    [
        ("/api/v1/me/password", "PUT"),
        ("/api/v1/me/password/temporary", "PUT"),
        ("/api/v1/me", "PATCH"),
    ],
)
def test_preflight_for_put_and_patch_from_frontend_is_allowed(
    client: TestClient, path: str, method: str
) -> None:
    """프런트엔드가 쓰는 PUT·PATCH(②-보정 AC-10)의 사전 요청이 허용된다."""
    response = client.options(
        path,
        headers={
            "Origin": ALLOWED,
            "Access-Control-Request-Method": method,
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ALLOWED
    assert response.headers["access-control-allow-credentials"] == "true"
    allowed_methods = {
        m.strip() for m in response.headers["access-control-allow-methods"].split(",")
    }
    assert method in allowed_methods
    assert "content-type" in response.headers["access-control-allow-headers"].lower()


def test_preflight_from_other_origin_gets_no_allow_origin(client: TestClient) -> None:
    response = _preflight(client, EVIL)

    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers


def test_simple_request_from_other_origin_gets_no_allow_origin(client: TestClient) -> None:
    response = client.get("/api/v1/health", headers={"Origin": EVIL})

    assert response.status_code == 200
    assert "access-control-allow-origin" not in response.headers


def test_simple_request_from_frontend_exposes_trace_id(client: TestClient) -> None:
    response = client.get("/api/v1/health", headers={"Origin": ALLOWED})

    assert response.headers["access-control-allow-origin"] == ALLOWED
    assert response.headers["access-control-allow-credentials"] == "true"
    assert "X-Trace-Id" in response.headers["access-control-expose-headers"]


# ---- 회귀: CORS가 직접 답하는 사전 요청에도 추적 ID·접근 로그가 남는다 ----


@pytest.mark.parametrize(("origin", "status"), [(ALLOWED, 200), (EVIL, 400)])
def test_preflight_gets_trace_id_header_and_access_log(
    client: TestClient, origin: str, status: int
) -> None:
    response = _preflight(client, origin)

    assert response.status_code == status
    trace_id = response.headers["X-Trace-Id"]
    assert TRACE_ID.fullmatch(trace_id)
    assert any(f"OPTIONS /api/v1/health -> {status}" in line for line in _log_lines_for(trace_id))


def test_unhandled_error_response_keeps_cors_and_trace_id(app: FastAPI) -> None:
    app.include_router(router)
    with TestClient(app) as test_client:
        response = test_client.get("/api/v1/_test/cors-boom", headers={"Origin": ALLOWED})

    assert response.status_code == 500
    assert response.headers["access-control-allow-origin"] == ALLOWED
    assert response.headers["access-control-allow-credentials"] == "true"
    trace_id = response.headers["X-Trace-Id"]
    assert response.json()["trace_id"] == trace_id
    lines = _log_lines_for(trace_id)
    assert any("RuntimeError: internal detail" in line for line in lines)
    assert any("GET /api/v1/_test/cors-boom -> 500" in line for line in lines)
