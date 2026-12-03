"""결과 업로드 테스트 공통 도구: 실제 SYNCBOX 결과·master 경로, 업로드 호출, 변형 파일, DB 조회.

`재활용_수거_우선순위/` 아래 파일은 읽기만 한다. 변형 파일은 메모리(바이트)나 `tmp_path`에 만든다.
"""

import csv
import io
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient
from openpyxl import Workbook, load_workbook
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import BACKEND_DIR
from app.raw_data.constants import RawKind
from app.results.models import ResultBatch, ResultBatchHistory, ResultUpload, ResultUploadError
from tests.auth_support import Tokens
from tests.permission_support import call
from tests.raw_data_support import load

DATA_DIR = BACKEND_DIR.parent / "재활용_수거_우선순위"
MASTER_CSV = DATA_DIR / "샘플 CSV" / "master.csv"
DAY28 = DATA_DIR / "SYNCBOX_결과" / "2026-11-28_00-12"
DAY29 = DATA_DIR / "SYNCBOX_결과" / "2026-11-29_00-12"
MASTER_LOADED_AT = datetime(2026, 12, 1, 9, 0, 0)

RESULTS = "/api/v1/admin/results"
UPLOADS = f"{RESULTS}/uploads"
BATCHES = f"{RESULTS}/batches"
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def load_real_master(db: Session) -> None:
    """샘플 master.csv(120개 수거함)를 테스트 스키마의 raw_bins에 적재한다."""
    load(db, RawKind.MASTER, MASTER_CSV, MASTER_LOADED_AT)


def batch_url(batch_id: str) -> str:
    return f"{BATCHES}/{batch_id}"


def errors_csv_url(upload_id: str) -> str:
    return f"{UPLOADS}/{upload_id}/errors.csv"


def upload(
    client: TestClient,
    tokens: Tokens | None,
    content: bytes,
    file_name: str,
    result_type: str,
    *,
    batch_id: str | None = None,
    pin_name: str = "pin_result",
    **data: str,
) -> httpx.Response:
    form = {"result_type": result_type, "pin_name": pin_name, **data}
    if batch_id is not None:
        form["batch_id"] = batch_id
    mime = XLSX_MIME if file_name.lower().endswith(".xlsx") else "text/csv"
    return call(
        client, tokens, "POST", UPLOADS, files={"file": (file_name, content, mime)}, data=form
    )


def upload_file(
    client: TestClient, tokens: Tokens | None, path: Path, *, batch_id: str | None = None
) -> httpx.Response:
    """실제 결과 파일을 올린다. 결과 종류는 파일 이름(bin_latest·bin_hourly)으로 정한다."""
    return upload(client, tokens, path.read_bytes(), path.name, path.stem, batch_id=batch_id)


def created(response: httpx.Response) -> dict[str, Any]:
    assert response.status_code == 201, response.text
    return response.json()


# ---- 변형 파일 ----


def read_csv(path: Path) -> list[list[str]]:
    with path.open(encoding="utf-8-sig", newline="") as source:
        return list(csv.reader(source))


def csv_bytes(rows: list[list[Any]]) -> bytes:
    buffer = io.StringIO()
    csv.writer(buffer, lineterminator="\n").writerows(rows)
    return buffer.getvalue().encode("utf-8")


def read_xlsx(path: Path) -> list[list[Any]]:
    workbook = load_workbook(path, data_only=True)
    try:
        return [list(row) for row in workbook["result"].iter_rows(values_only=True)]
    finally:
        workbook.close()


def xlsx_bytes(rows: list[list[Any]], *, sheet: str = "result") -> bytes:
    workbook = Workbook()
    worksheet = workbook.active
    assert worksheet is not None
    worksheet.title = sheet
    for row in rows:
        worksheet.append(row)
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def column(header: list[str], name: str) -> int:
    return header.index(name)


def set_cell(rows: list[list[Any]], line: int, name: str, value: Any) -> None:
    """`line`(헤더를 1행으로 센 행 번호) 행의 `name` 열 값을 바꾼다."""
    rows[line - 1][column(rows[0], name)] = value


# ---- DB 조회 ----


def table_counts(db: Session) -> dict[str, int]:
    return {
        model.__tablename__: int(db.scalar(select(func.count()).select_from(model)) or 0)
        for model in (ResultBatch, ResultUpload, ResultUploadError, ResultBatchHistory)
    }


def upload_record(db: Session, upload_id: str) -> ResultUpload:
    query = select(ResultUpload).where(ResultUpload.id == upload_id)
    record = db.scalar(query.execution_options(populate_existing=True))
    assert record is not None
    return record


def upload_content(db: Session, upload_id: str) -> bytes | None:
    return db.scalar(select(ResultUpload.content).where(ResultUpload.id == upload_id))


def batch_record(db: Session, batch_id: str) -> ResultBatch:
    query = select(ResultBatch).where(ResultBatch.id == batch_id)
    record = db.scalar(query.execution_options(populate_existing=True))
    assert record is not None
    return record


def history_actions(db: Session, batch_id: str) -> list[str]:
    query = (
        select(ResultBatchHistory.action)
        .where(ResultBatchHistory.batch_id == batch_id)
        .order_by(ResultBatchHistory.id)
    )
    return list(db.scalars(query))
