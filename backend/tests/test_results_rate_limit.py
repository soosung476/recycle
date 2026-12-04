"""업로드 요청 횟수 제한과 권한(스토리 ⑥-1 AC-8, B7·T4).

새 묶음을 만드는 업로드(batch_id 없음)는 같은 IP에서 60초에 1번이다. 기존 묶음에 파일을 더하거나
바꾸는 업로드는 세지 않는다(두 파일 묶음을 1회로 셈). IP는 HMAC 해시로만 DB에 남는다.
"""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import client_ip_hmac
from app.members.constants import RoleCode
from app.results import router as results_router
from app.results.models import ResultBatch, ResultBatchHistory, ResultUpload, ResultUploadError
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import CLIENT_IP, FakeClock, Tokens
from tests.helpers import make_settings
from tests.permission_support import FORBIDDEN, call, login_as, put_action
from tests.result_support import (
    BATCHES,
    DAY28,
    DAY29,
    UPLOADS,
    batch_url,
    created,
    errors_csv_url,
    load_real_master,
    table_counts,
    upload,
    upload_file,
)

LATEST = DAY28 / "bin_latest.xlsx"
HOURLY = DAY28 / "bin_hourly.xlsx"
OTHER_IP = "198.51.100.23"


@pytest.fixture
def limit(app: FastAPI) -> dict[str, bool]:
    """요청 횟수 제한 설정을 테스트에서 정한다(기본: 켬)."""
    state = {"enabled": True}
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: state["enabled"]
    return state


@pytest.fixture
def root(
    client: TestClient, db_session: Session, seeded: None, clock: FakeClock, limit: dict[str, bool]
) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def other_ip_client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, client=(OTHER_IP, 40000)) as other:
        yield other


def _limited(response: Any, retry_after: str) -> None:
    assert response.status_code == 429, response.text
    assert response.json() == {
        "code": "RATE_LIMITED",
        "message": "업로드 요청이 너무 잦습니다. 잠시 후 다시 시도하세요.",
    }
    assert response.headers["retry-after"] == retry_after


def test_second_new_batch_from_same_ip_within_60_seconds_is_429(
    client: TestClient, db_session: Session, root: Tokens, clock: FakeClock
) -> None:
    batch_id = created(upload_file(client, root, LATEST))["batch_id"]
    before = table_counts(db_session)

    _limited(upload_file(client, root, DAY29 / "bin_latest.xlsx"), "60")
    assert table_counts(db_session) == before

    # 같은 묶음에 두 번째 파일을 넣거나 바꾸는 업로드는 세지 않는다
    assert created(upload_file(client, root, HOURLY, batch_id=batch_id))["ready"] is True
    replaced = upload_file(client, root, DAY28 / "bin_hourly.csv", batch_id=batch_id)
    assert created(replaced)["ready"] is True

    clock.advance(seconds=59)
    _limited(upload_file(client, root, DAY29 / "bin_latest.xlsx"), "1")

    clock.advance(seconds=1)  # 60초가 지남
    again = created(upload_file(client, root, DAY29 / "bin_latest.xlsx"))
    assert again["batch_id"] != batch_id
    _limited(upload_file(client, root, DAY29 / "bin_hourly.xlsx"), "60")


def test_retry_after_is_exposed_to_frontend_origin(client: TestClient, root: Tokens) -> None:
    created(upload_file(client, root, LATEST))
    frontend = "http://localhost:5173"
    files = {"file": ("bin_latest.xlsx", LATEST.read_bytes(), "application/octet-stream")}
    data = {"result_type": "bin_latest", "pin_name": "pin"}

    response = call(
        client, root, "POST", UPLOADS, files=files, data=data, headers={"Origin": frontend}
    )

    _limited(response, "60")
    assert response.headers["access-control-allow-origin"] == frontend
    exposed = response.headers["access-control-expose-headers"]
    assert "Retry-After" in {name.strip() for name in exposed.split(",")}


def test_limit_is_per_ip_not_per_admin(
    client: TestClient,
    other_ip_client: TestClient,
    db_session: Session,
    root: Tokens,
) -> None:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    created(upload_file(client, root, LATEST))

    _limited(upload_file(client, mid, LATEST), "60")  # 같은 IP의 다른 관리자
    created(upload_file(other_ip_client, mid, LATEST))  # 다른 IP


def test_rejected_upload_does_not_count(client: TestClient, root: Tokens) -> None:
    rejected = upload(client, root, b"not,a,result\n", "bin_latest.csv", "bin_latest")
    assert rejected.status_code == 400

    created(upload_file(client, root, LATEST))


def test_disabled_limit_allows_back_to_back_new_batches(
    client: TestClient, root: Tokens, limit: dict[str, bool]
) -> None:
    limit["enabled"] = False

    first = created(upload_file(client, root, LATEST))
    second = created(upload_file(client, root, LATEST))
    third = created(upload_file(client, root, DAY29 / "bin_hourly.xlsx"))

    assert len({first["batch_id"], second["batch_id"], third["batch_id"]}) == 3


def test_limit_setting_comes_from_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    for enabled in (True, False):
        settings = make_settings(upload_rate_limit_enabled=enabled)
        monkeypatch.setattr(results_router, "get_settings", lambda settings=settings: settings)
        assert upload_rate_limit_enabled() is enabled


def _string_values(db: Session) -> list[str]:
    values: list[str] = []
    for model in (ResultBatch, ResultUpload, ResultUploadError, ResultBatchHistory):
        for record in db.scalars(select(model).execution_options(populate_existing=True)):
            for column in model.__table__.columns:
                value = getattr(record, column.key)
                if isinstance(value, str):
                    values.append(value)
                elif isinstance(value, bytes) and column.key != "content":
                    values.append(value.decode("utf-8", "replace"))
    return values


def test_client_ip_is_stored_only_as_hmac(
    app: FastAPI, db_session: Session, root: Tokens, limit: dict[str, bool]
) -> None:
    with TestClient(app, client=(CLIENT_IP, 50000)) as from_ip:
        batch_id = created(upload_file(from_ip, root, LATEST))["batch_id"]
        _limited(upload_file(from_ip, root, LATEST), "60")

    stored = db_session.scalar(
        select(ResultBatch.created_ip_hash).where(ResultBatch.id == batch_id)
    )
    assert stored == client_ip_hmac(CLIENT_IP)
    assert len(stored) == 64
    values = _string_values(db_session)
    assert values
    assert not [value for value in values if CLIENT_IP in value]


# ---- 권한 ----


def _all_calls(
    client: TestClient, tokens: Tokens | None, batch_id: str, upload_id: str
) -> dict[str, int]:
    return {
        "upload": upload_file(client, tokens, HOURLY, batch_id=batch_id).status_code,
        "list": call(client, tokens, "GET", BATCHES).status_code,
        "read": call(client, tokens, "GET", batch_url(batch_id)).status_code,
        "cancel": call(client, tokens, "POST", f"{batch_url(batch_id)}/cancel").status_code,
        "errors": call(client, tokens, "GET", errors_csv_url(upload_id)).status_code,
    }


@pytest.fixture
def mid_batch(client: TestClient, db_session: Session, root: Tokens) -> tuple[Tokens, str, str]:
    mid = login_as(client, db_session, RoleCode.MIDDLE_ADMIN)
    batch = created(upload_file(client, mid, LATEST))
    return mid, batch["batch_id"], batch["files"]["bin_latest"]["upload_id"]


def test_revoking_apply_blocks_upload_and_cancel(
    client: TestClient, root: Tokens, mid_batch: tuple[Tokens, str, str]
) -> None:
    mid, batch_id, _ = mid_batch
    assert put_action(client, root, "mid_admin", "admin_results", "apply", False).status_code == 200

    blocked = upload_file(client, mid, HOURLY, batch_id=batch_id)
    new_batch = upload_file(client, mid, DAY29 / "bin_latest.xlsx")
    cancel = call(client, mid, "POST", f"{batch_url(batch_id)}/cancel")

    for response in (blocked, new_batch, cancel):
        assert response.status_code == 403
        assert response.json() == FORBIDDEN
    assert call(client, mid, "GET", batch_url(batch_id)).status_code == 200  # 조회는 그대로
    assert call(client, mid, "GET", BATCHES).status_code == 200


def test_revoking_read_blocks_batch_views(
    client: TestClient, root: Tokens, mid_batch: tuple[Tokens, str, str]
) -> None:
    mid, batch_id, _ = mid_batch
    assert put_action(client, root, "mid_admin", "admin_results", "read", False).status_code == 200

    shown = call(client, mid, "GET", batch_url(batch_id))
    listed = call(client, mid, "GET", BATCHES)

    for response in (shown, listed):
        assert response.status_code == 403
        assert response.json() == FORBIDDEN


def test_user_gets_403_and_anonymous_gets_401_on_every_results_api(
    client: TestClient, db_session: Session, mid_batch: tuple[Tokens, str, str]
) -> None:
    _, batch_id, upload_id = mid_batch
    user = login_as(client, db_session, RoleCode.USER)

    assert _all_calls(client, user, batch_id, upload_id) == dict.fromkeys(
        ("upload", "list", "read", "cancel", "errors"), 403
    )
    assert _all_calls(client, None, batch_id, upload_id) == dict.fromkeys(
        ("upload", "list", "read", "cancel", "errors"), 401
    )


def test_admin_role_without_apply_by_default_can_read_but_not_upload(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    admin = login_as(client, db_session, RoleCode.ADMIN)

    assert upload_file(client, admin, LATEST).status_code == 403
    assert call(client, admin, "GET", BATCHES).json() == {"batches": []}
