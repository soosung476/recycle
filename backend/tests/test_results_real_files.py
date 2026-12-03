"""실제 SYNCBOX 결과 파일 업로드(스토리 ⑥-1 AC-2).

샘플 master.csv를 테스트 스키마에 적재한 뒤 `SYNCBOX_결과/` 폴더의 파일을 그대로 올린다.
"""

from datetime import timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.members.constants import RoleCode
from app.results.router import upload_rate_limit_enabled
from tests.auth_support import FakeClock, Tokens
from tests.permission_support import login_as
from tests.result_support import (
    DAY28,
    DAY29,
    created,
    csv_bytes,
    load_real_master,
    read_csv,
    upload,
    upload_file,
    upload_record,
)


@pytest.fixture(autouse=True)
def unlimited(app: FastAPI) -> None:
    app.dependency_overrides[upload_rate_limit_enabled] = lambda: False


@pytest.fixture
def root(client: TestClient, db_session: Session, seeded: None) -> Tokens:
    load_real_master(db_session)
    return login_as(client, db_session, RoleCode.SUPER_ADMIN)


def _upload_pair(
    client: TestClient, tokens: Tokens, folder: Any, extension: str
) -> tuple[dict[str, Any], dict[str, Any]]:
    first = created(upload_file(client, tokens, folder / f"bin_latest.{extension}"))
    batch_id = first["batch_id"]
    second = created(
        upload_file(client, tokens, folder / f"bin_hourly.{extension}", batch_id=batch_id)
    )
    return first, second


def test_xlsx_pair_of_2026_11_28_fills_one_batch(
    client: TestClient, db_session: Session, root: Tokens, clock: FakeClock
) -> None:
    clock.now = clock.now.replace(microsecond=0)
    first = created(upload_file(client, root, DAY28 / "bin_latest.xlsx"))

    assert first["status"] == "pending"
    assert first["period_start"] == "2026-11-28 00:00:00"
    assert first["period_end"] == "2026-11-28 12:00:00"
    assert first["ready"] is False
    assert first["missing"] == ["bin_hourly"]
    assert first["files"]["bin_hourly"] is None
    created_at = clock.now.strftime("%Y-%m-%d %H:%M:%S")
    assert first["created_at"] == created_at
    assert first["expires_at"] == (clock.now + timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    latest = first["files"]["bin_latest"]
    assert latest["result_type"] == "bin_latest"
    assert latest["file_name"] == "bin_latest.xlsx"
    assert latest["file_format"] == "xlsx"
    assert latest["pin_name"] == "pin_result"
    assert latest["uploaded_at"] == created_at
    # XLSX 문서 속성(docProps/core.xml)의 수정 시각 2026-12-03T05:40:19Z를 KST로 바꾼 값
    assert latest["exported_at"] == "2026-12-03 14:40:19"
    assert latest["row_count"] == 120
    assert latest["valid"] is True
    assert latest["error_count"] == 0
    assert latest["errors"] == []
    assert len(latest["preview_rows"]) == 10
    assert latest["preview_rows"][0] == {
        "period_start": "2026-11-28 00:00:00",
        "period_end": "2026-11-28 12:00:00",
        "zone_id": "PZ001",
        "zone_name": "금촌2동 행정복지센터",
        "bin_id": "B001",
        "bin_name": "금촌2동 행정복지센터 실습 1호",
        "bin_type": "종이팩",
        "measured_at": "2026-09-24 22:00:00",
        "last_collected_at": None,
        "fill_pct": "55.17",
        "threshold_pct": "80",
        "is_over_threshold": "0",
    }
    assert [row["bin_id"] for row in latest["preview_rows"]] == [f"B{n:03d}" for n in range(1, 11)]

    second = created(
        upload_file(client, root, DAY28 / "bin_hourly.xlsx", batch_id=first["batch_id"])
    )

    assert second["batch_id"] == first["batch_id"]
    assert second["ready"] is True
    assert second["missing"] == []
    hourly = second["files"]["bin_hourly"]
    assert hourly["row_count"] == 344
    assert hourly["valid"] is True
    assert hourly["error_count"] == 0
    assert hourly["preview_rows"][0]["hour_start"] == "2026-11-28 01:00:00"
    assert hourly["preview_rows"][0]["measurement_count"] == "1"
    assert hourly["preview_rows"][0]["avg_fill_pct"] == "68.6"
    assert second["files"]["bin_latest"]["upload_id"] == latest["upload_id"]
    # 업로드 ID는 UUID v7(서버가 만든 순서): 나중 업로드가 더 크다
    assert hourly["upload_id"] > latest["upload_id"]
    assert (
        upload_record(db_session, hourly["upload_id"]).content
        == (DAY28 / "bin_hourly.xlsx").read_bytes()
    )


def test_csv_pair_gives_same_result_and_same_fingerprint_as_xlsx(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    _, xlsx_batch = _upload_pair(client, root, DAY28, "xlsx")
    csv_latest, csv_batch = _upload_pair(client, root, DAY28, "csv")

    assert csv_latest["batch_id"] != xlsx_batch["batch_id"]
    assert csv_batch["ready"] is True
    assert (csv_batch["period_start"], csv_batch["period_end"]) == (
        "2026-11-28 00:00:00",
        "2026-11-28 12:00:00",
    )
    for result_type in ("bin_latest", "bin_hourly"):
        xlsx_view = xlsx_batch["files"][result_type]
        csv_view = csv_batch["files"][result_type]
        assert csv_view["file_format"] == "csv"
        assert csv_view["exported_at"] is None  # CSV는 내보내기 시각을 확인할 수 없다
        for key in ("row_count", "valid", "error_count", "errors", "preview_rows"):
            assert csv_view[key] == xlsx_view[key], (result_type, key)
        xlsx_record = upload_record(db_session, xlsx_view["upload_id"])
        csv_record = upload_record(db_session, csv_view["upload_id"])
        assert xlsx_record.normalized_sha256 is not None
        assert csv_record.normalized_sha256 == xlsx_record.normalized_sha256
        assert csv_record.content_sha256 != xlsx_record.content_sha256
    assert csv_batch["files"]["bin_latest"]["row_count"] == 120
    assert csv_batch["files"]["bin_hourly"]["row_count"] == 344


@pytest.mark.parametrize("extension", ["xlsx", "csv"])
def test_2026_11_29_files_are_valid(client: TestClient, root: Tokens, extension: str) -> None:
    _, second = _upload_pair(client, root, DAY29, extension)

    assert (second["period_start"], second["period_end"]) == (
        "2026-11-29 00:00:00",
        "2026-11-29 12:00:00",
    )
    assert second["ready"] is True
    latest, hourly = second["files"]["bin_latest"], second["files"]["bin_hourly"]
    assert (latest["row_count"], latest["valid"], latest["error_count"]) == (120, True, 0)
    assert (hourly["row_count"], hourly["valid"], hourly["error_count"]) == (306, True, 0)


def test_unconfirmed_row_stays_null_in_preview_and_row_order_does_not_change_fingerprint(
    client: TestClient, db_session: Session, root: Tokens
) -> None:
    original = created(upload_file(client, root, DAY28 / "bin_latest.csv"))
    rows = read_csv(DAY28 / "bin_latest.csv")
    header, body = rows[0], rows[1:]
    b018 = next(row for row in body if row[header.index("bin_id")] == "B018")
    reordered = [header, b018, *(row for row in body if row is not b018)]

    response = created(upload(client, root, csv_bytes(reordered), "moved.csv", "bin_latest"))

    view = response["files"]["bin_latest"]
    assert view["valid"] is True
    first = view["preview_rows"][0]
    assert first["bin_id"] == "B018"
    # 미확인 수거함: 세 값 모두 null(0이나 정상으로 바꾸지 않음), 수거 시각은 그대로
    assert first["fill_pct"] is None
    assert first["is_over_threshold"] is None
    assert first["measured_at"] is None
    assert first["last_collected_at"] == "2026-11-28 11:51:57"
    assert first["threshold_pct"] == "75"
    # 행 순서·파일명은 지문에 넣지 않는다
    original_record = upload_record(db_session, original["files"]["bin_latest"]["upload_id"])
    moved_record = upload_record(db_session, view["upload_id"])
    assert moved_record.normalized_sha256 == original_record.normalized_sha256
