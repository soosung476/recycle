"""관리자 조치 요청 관리 테스트 공통 도구: 경로, 호출(목록·상세·상태 변경), 요청·이력 행 넣기."""

import uuid
from datetime import datetime
from typing import Any

import httpx
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.core.ids import uuid7
from app.inspections.models import InspectionRequest, InspectionRequestHistory
from tests.auth_support import Tokens
from tests.dashboard_support import master_zone_of
from tests.permission_support import call

BASE = "/api/v1/admin/requests"
LIST_URL = f"{BASE}/list"


def detail_url(request_id: Any) -> str:
    return f"{BASE}/{request_id}"


def post_list(client: TestClient, tokens: Tokens | None, **body: Any) -> httpx.Response:
    return call(client, tokens, "POST", LIST_URL, json=body)


def get_detail(client: TestClient, tokens: Tokens | None, request_id: Any) -> httpx.Response:
    return call(client, tokens, "GET", detail_url(request_id))


def status_url(request_id: Any) -> str:
    return f"{BASE}/{request_id}/status"


def put_status(
    client: TestClient, tokens: Tokens | None, request_id: Any, **body: Any
) -> httpx.Response:
    return call(client, tokens, "PUT", status_url(request_id), json=body)


def text(value: datetime | None) -> str | None:
    return None if value is None else value.strftime("%Y-%m-%d %H:%M:%S")


def insert_request(
    db: Session,
    *,
    bin_id: str,
    requester_id: uuid.UUID,
    created_at: datetime,
    status: str = "received",
    reason: str = "가득 찼습니다.",
    result: str | None = None,
    result_reason: str | None = None,
    processed_by_id: uuid.UUID | None = None,
    processed_at: datetime | None = None,
    updated_at: datetime | None = None,
    version: int = 1,
    request_id: uuid.UUID | None = None,
) -> InspectionRequest:
    """요청 1건과 등록 이력(CREATE)을 DB에 직접 넣고 커밋한다(zone_id는 master의 구역)."""
    request = InspectionRequest(
        id=request_id or uuid7(),
        bin_id=bin_id,
        zone_id=master_zone_of(bin_id),
        requester_member_id=requester_id,
        reason=reason,
        status=status,
        result=result,
        result_reason=result_reason,
        version=version,
        created_at=created_at,
        updated_at=updated_at or created_at,
        processed_by_member_id=processed_by_id,
        processed_at=processed_at,
    )
    db.add(request)
    db.flush()
    db.add(
        InspectionRequestHistory(
            request_id=request.id,
            actor_member_id=requester_id,
            action="CREATE",
            from_status=None,
            to_status="received",
            result=None,
            reason=reason,
            version=1,
            created_at=created_at,
        )
    )
    db.commit()
    return request
