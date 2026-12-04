"""오류 행 CSV 다운로드(스토리 ⑥-1 AC-6, P5·L4·L5)."""

import csv
import io
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from app.results.service import _csv_cell
from tests.auth_support import Tokens
from tests.permission_support import FORBIDDEN, call, login_as, put_action
from tests.result_support import (
    DAY28,
    created,
    csv_bytes,
    errors_csv_url,
    load_real_master,
    read_csv,
    set_cell,
    upload,
    upload_file,
)

BOM = b"\xef\xbb\xbf"  # UTF-8 BOM


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


@pytest.fixture
def mid(client: TestClient, db_session: Session, root: Tokens) -> Tokens:
    return login_as(client, db_session, RoleCode.MIDDLE_ADMIN)


def _upload_150_errors(client: TestClient, tokens: Tokens) -> dict[str, Any]:
    """2~151행에 오류가 1건씩, 모두 150건인 bin_hourly 업로드."""
    rows = read_csv(DAY28 / "bin_hourly.csv")
    for line in range(2, 150):
        set_cell(rows, line, "avg_fill_pct", "=1+1")
    set_cell(rows, 150, "measurement_count", "-5")
    set_cell(rows, 151, "zone_id", "@SUM(A1)")  # 기준 구역과 다름
    response = upload(client, tokens, csv_bytes(rows), "bin_hourly.csv", "bin_hourly")
    return created(response)["files"]["bin_hourly"]


def _rows(content: bytes) -> list[list[str]]:
    assert content.startswith(BOM)
    return list(csv.reader(io.StringIO(content[len(BOM) :].decode("utf-8"), newline="")))


def test_error_csv_has_bom_header_and_every_error_in_file_order(
    client: TestClient, mid: Tokens
) -> None:
    view = _upload_150_errors(client, mid)
    assert view["error_count"] == 150
    assert len(view["errors"]) == 100

    response = call(client, mid, "GET", errors_csv_url(view["upload_id"]))

    assert response.status_code == 200
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment;")
    assert "bin_hourly" in disposition
    assert response.content[:3] == b"\xef\xbb\xbf"
    rows = _rows(response.content)
    assert rows[0] == ["row", "field", "reason", "value"]
    assert len(rows) == 1 + 150  # 100건 제한 없이 모든 오류
    assert [int(row[0]) for row in rows[1:]] == list(range(2, 152))
    assert {tuple(row[1:4:2]) for row in rows[1:149]} == {("avg_fill_pct", "'=1+1")}  # 수식 방지
    assert rows[149][1::2] == ["measurement_count", "'-5"]
    assert rows[150][1::2] == ["zone_id", "'@SUM(A1)"]
    assert all(row[2] for row in rows[1:])  # 사유


def test_error_csv_is_header_only_for_valid_upload(client: TestClient, mid: Tokens) -> None:
    view = created(upload_file(client, mid, DAY28 / "bin_latest.xlsx"))["files"]["bin_latest"]

    response = call(client, mid, "GET", errors_csv_url(view["upload_id"]))

    assert response.status_code == 200
    assert response.content == BOM + b"row,field,reason,value\r\n"
    assert "bin_latest" in response.headers["content-disposition"]


def test_error_csv_needs_download_permission(client: TestClient, root: Tokens, mid: Tokens) -> None:
    view = _upload_150_errors(client, mid)
    url = errors_csv_url(view["upload_id"])
    assert call(client, mid, "GET", url).status_code == 200

    revoked = put_action(client, root, "mid_admin", "admin_results", "download", False)
    assert revoked.status_code == 200

    response = call(client, mid, "GET", url)
    assert response.status_code == 403
    assert response.json() == FORBIDDEN


def test_error_csv_of_other_admins_upload_is_404(
    client: TestClient, root: Tokens, mid: Tokens
) -> None:
    view = _upload_150_errors(client, mid)

    response = call(client, root, "GET", errors_csv_url(view["upload_id"]))
    unknown = call(client, mid, "GET", errors_csv_url("01900000-0000-7000-8000-000000000000"))
    malformed = call(client, mid, "GET", errors_csv_url("not-a-uuid"))

    assert response.status_code == 404
    assert response.json()["code"] == "NOT_FOUND"
    assert unknown.status_code == 404
    assert malformed.status_code == 400
    assert malformed.json()["field"] == "upload_id"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("=1+1", "'=1+1"),
        ("+1", "'+1"),
        ("-1", "'-1"),
        ("@cmd", "'@cmd"),
        ("\tx", "'\tx"),
        ("\rx", "'\rx"),
        ("a=1", "a=1"),
        (" =1", " =1"),
        ("", ""),
        (None, ""),
    ],
)
def test_csv_cell_guards_formula_prefixes(value: str | None, expected: str) -> None:
    assert _csv_cell(value) == expected
