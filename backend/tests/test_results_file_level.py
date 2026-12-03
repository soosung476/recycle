"""결과 파일 수준 검사(스토리 ⑥-1 AC-3, R-2 multipart 입력값, ⑥-2 AC-9 `FILE_TOO_LARGE`).

실패하면 400과 `field: file`이고 아무것도 저장하지 않는다(묶음·업로드 행 수 그대로).
"""

import json
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results import repository as results_repository
from app.results.constants import UPLOAD_STATEMENT_OVERHEAD
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import Tokens
from tests.permission_support import call, login_as
from tests.result_support import (
    DAY28,
    UPLOADS,
    created,
    csv_bytes,
    load_real_master,
    read_csv,
    read_xlsx,
    table_counts,
    upload,
    xlsx_bytes,
)

LATEST_XLSX = DAY28 / "bin_latest.xlsx"
LATEST_CSV = DAY28 / "bin_latest.csv"
HOURLY_CSV = DAY28 / "bin_hourly.csv"
EXPECTED_LATEST_HEADER = (
    "period_start,period_end,zone_id,zone_name,bin_id,bin_name,bin_type,measured_at,"
    "last_collected_at,fill_pct,threshold_pct,is_over_threshold"
)


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _rejected(
    client: TestClient,
    db: Session,
    tokens: Tokens,
    content: bytes,
    file_name: str,
    result_type: str = "bin_latest",
    **kwargs: Any,
) -> dict[str, Any]:
    before = table_counts(db)
    response = upload(client, tokens, content, file_name, result_type, **kwargs)
    assert response.status_code == 400, response.text
    assert table_counts(db) == before
    return response.json()


def _swap_columns(rows: list[list[Any]], first: int, second: int) -> list[list[Any]]:
    swapped = [list(row) for row in rows]
    for row in swapped:
        row[first], row[second] = row[second], row[first]
    return swapped


def test_other_extension_is_unsupported_file_type(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    body = _rejected(client, db_session, root, LATEST_CSV.read_bytes(), "bin_latest.txt")

    assert body == {
        "code": "UNSUPPORTED_FILE_TYPE",
        "message": ".xlsx 또는 .csv 파일만 올릴 수 있습니다.",
        "field": "file",
    }


def test_extension_is_case_insensitive(client: TestClient, root: Tokens) -> None:
    response = upload(client, root, LATEST_XLSX.read_bytes(), "BIN_LATEST.XLSX", "bin_latest")

    view = created(response)["files"]["bin_latest"]
    assert (view["file_name"], view["file_format"], view["valid"]) == (
        "BIN_LATEST.XLSX",
        "xlsx",
        True,
    )


@pytest.mark.parametrize(
    "content",
    [
        b"not a zip file",
        LATEST_CSV.read_bytes(),  # 이름만 .xlsx인 CSV
        LATEST_XLSX.read_bytes()[:4000],  # 중간에서 잘린 XLSX
    ],
    ids=["text", "csv-renamed", "truncated"],
)
def test_broken_xlsx_is_file_read_error(
    client: TestClient, db_session: Session, root: Tokens, content: bytes
) -> None:
    body = _rejected(client, db_session, root, content, "bin_latest.xlsx")

    assert body["code"] == "FILE_READ_ERROR"
    assert body["field"] == "file"


def test_cp949_csv_is_file_read_error(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    text = LATEST_CSV.read_text(encoding="utf-8")

    body = _rejected(client, db_session, root, text.encode("cp949"), "bin_latest.csv")

    assert body["code"] == "FILE_READ_ERROR"
    assert body["field"] == "file"
    assert "UTF-8" in body["message"]


def test_csv_with_utf8_bom_is_read(client: TestClient, root: Tokens) -> None:
    content = b"\xef\xbb\xbf" + LATEST_CSV.read_bytes()

    view = created(upload(client, root, content, "bom.csv", "bin_latest"))["files"]["bin_latest"]

    assert (view["row_count"], view["valid"]) == (120, True)


def test_xlsx_without_result_sheet_is_rejected(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    content = xlsx_bytes(read_xlsx(LATEST_XLSX), sheet="Sheet1")

    body = _rejected(client, db_session, root, content, "bin_latest.xlsx")

    assert body == {
        "code": "RESULT_SHEET_MISSING",
        "message": "XLSX에 result 시트가 없습니다.",
        "field": "file",
    }


def _header_cases() -> list[Any]:
    csv_rows = read_csv(LATEST_CSV)
    xlsx_rows = read_xlsx(LATEST_XLSX)
    missing = [row[:-1] for row in csv_rows]  # is_over_threshold 열이 빠짐
    return [
        pytest.param(
            csv_bytes(_swap_columns(csv_rows, 2, 4)), "a.csv", "bin_latest", id="csv-order"
        ),
        pytest.param(
            xlsx_bytes(_swap_columns(xlsx_rows, 0, 1)), "a.xlsx", "bin_latest", id="xlsx-order"
        ),
        pytest.param(csv_bytes(missing), "a.csv", "bin_latest", id="csv-missing"),
        pytest.param(LATEST_CSV.read_bytes(), "a.csv", "bin_hourly", id="other-type-header"),
        pytest.param(HOURLY_CSV.read_bytes(), "a.csv", "bin_latest", id="hourly-as-latest"),
        pytest.param(b"", "a.csv", "bin_latest", id="empty-csv"),
    ]


@pytest.mark.parametrize(("content", "file_name", "result_type"), _header_cases())
def test_wrong_header_is_invalid_header_with_expected_header(
    client: TestClient,
    db_session: Session,
    root: Tokens,
    content: bytes,
    file_name: str,
    result_type: str,
) -> None:
    body = _rejected(client, db_session, root, content, file_name, result_type)

    assert body["code"] == "INVALID_HEADER"
    assert body["field"] == "file"
    expected = EXPECTED_LATEST_HEADER if result_type == "bin_latest" else "hour_start"
    assert expected in body["message"]


def test_xlsx_trailing_empty_columns_and_blank_rows_are_ignored(
    client: TestClient, root: Tokens
) -> None:
    rows = [[*row, None, None] for row in read_xlsx(LATEST_XLSX)]
    rows[0][-1] = "   "  # 헤더 오른쪽 끝의 공백 칸
    rows.insert(5, [None] * len(rows[0]))  # 완전히 빈 행(6행)
    rows.insert(8, ["", "  "])  # 공백뿐인 행(9행)

    view = created(upload(client, root, xlsx_bytes(rows), "gaps.xlsx", "bin_latest"))

    latest = view["files"]["bin_latest"]
    assert (latest["row_count"], latest["valid"], latest["error_count"]) == (120, True, 0)
    assert [row["bin_id"] for row in latest["preview_rows"][3:6]] == ["B004", "B005", "B006"]


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_header_only_file_is_empty_file(
    client: TestClient, db_session: Session, root: Tokens, extension: str
) -> None:
    if extension == "csv":
        content = csv_bytes(read_csv(LATEST_CSV)[:1] + [[], ["", " "]])
    else:
        content = xlsx_bytes(read_xlsx(LATEST_XLSX)[:1] + [[None, " "]])

    body = _rejected(client, db_session, root, content, f"bin_latest.{extension}")

    assert body == {
        "code": "EMPTY_FILE",
        "message": "헤더 아래에 데이터 행이 없습니다.",
        "field": "file",
    }


# ---- multipart 입력값(R-2) ----


@pytest.mark.parametrize(
    ("data", "field"),
    [
        ({"pin_name": "pin"}, "result_type"),
        ({"result_type": "bin_daily", "pin_name": "pin"}, "result_type"),
        ({"result_type": "bin_latest"}, "pin_name"),
        ({"result_type": "bin_latest", "pin_name": "   "}, "pin_name"),
        ({"result_type": "bin_latest", "pin_name": "p" * 101}, "pin_name"),
        ({"result_type": "bin_latest", "pin_name": "pin", "batch_id": "abc"}, "batch_id"),
    ],
)
def test_invalid_form_fields_are_validation_error(
    client: TestClient, db_session: Session, root: Tokens, data: dict[str, str], field: str
) -> None:
    before = table_counts(db_session)
    files = {"file": ("bin_latest.csv", LATEST_CSV.read_bytes(), "text/csv")}

    response = call(client, root, "POST", UPLOADS, files=files, data=data)

    assert response.status_code == 400, response.text
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["field"] == field
    assert table_counts(db_session) == before


def test_missing_or_non_file_part_is_validation_error(client: TestClient, root: Tokens) -> None:
    data = {"result_type": "bin_latest", "pin_name": "pin"}

    missing = call(client, root, "POST", UPLOADS, data=data)
    text_part = call(client, root, "POST", UPLOADS, data={**data, "file": "bin_latest.csv"})
    no_name = call(client, root, "POST", UPLOADS, data=data, files={"file": ("", b"", "text/csv")})

    assert missing.status_code == 400
    assert missing.json() == {
        "code": "VALIDATION_ERROR",
        "message": "필수 입력값입니다.",
        "field": "file",
    }
    for response in (text_part, no_name):
        assert response.status_code == 400, response.text
        assert response.json()["code"] == "VALIDATION_ERROR"
        assert response.json()["field"] == "file"


def test_pin_name_is_trimmed_and_path_is_dropped_from_file_name(
    client: TestClient, root: Tokens
) -> None:
    response = upload(
        client,
        root,
        LATEST_CSV.read_bytes(),
        "C:\\exports\\bin_latest.csv",
        "bin_latest",
        pin_name="  latest_pin  ",
    )

    view = created(response)["files"]["bin_latest"]
    assert view["pin_name"] == "latest_pin"
    assert view["file_name"] == "bin_latest.csv"


# ---- 스토리 ⑥-2 R-8(c): DB max_allowed_packet을 넘는 파일 ----


def test_max_allowed_packet_is_read_from_db(db_session: Session) -> None:
    value = results_repository.max_allowed_packet(db_session)

    assert value >= 1024  # MariaDB 최솟값 1KiB(기본 16MiB)


def test_file_larger_than_max_allowed_packet_is_file_too_large(
    client: TestClient, db_session: Session, root: Tokens, monkeypatch: pytest.MonkeyPatch
) -> None:
    content = LATEST_XLSX.read_bytes()
    monkeypatch.setattr(results_repository, "max_allowed_packet", lambda db: len(content) - 1)

    body = _rejected(client, db_session, root, content, "bin_latest.xlsx")

    assert (body["code"], body["field"]) == ("FILE_TOO_LARGE", "file")
    assert "max_allowed_packet" in body["message"]
    assert f"{len(content):,}바이트" in body["message"]


def test_statement_size_counts_hex_encoded_content_twice(
    client: TestClient, db_session: Session, root: Tokens, monkeypatch: pytest.MonkeyPatch
) -> None:
    # PyMySQL은 파일 내용을 16진 문자열로 보내므로 파일 크기의 2배 + 미리보기·여유분이 필요하다.
    content = LATEST_CSV.read_bytes()
    preview = created(upload(client, root, content, "bin_latest.csv", "bin_latest"))
    preview_json = json.dumps(preview["files"]["bin_latest"]["preview_rows"], ensure_ascii=False)
    needed = 2 * len(content) + 2 * len(preview_json.encode("utf-8")) + UPLOAD_STATEMENT_OVERHEAD
    assert needed > len(content) * 2

    monkeypatch.setattr(results_repository, "max_allowed_packet", lambda db: needed - 1)
    body = _rejected(client, db_session, root, content, "bin_latest.csv")
    assert body["code"] == "FILE_TOO_LARGE"

    monkeypatch.setattr(results_repository, "max_allowed_packet", lambda db: needed)
    created(upload(client, root, content, "bin_latest.csv", "bin_latest"))
