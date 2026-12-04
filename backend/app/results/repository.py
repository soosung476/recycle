"""결과 업로드 저장소: 묶음·업로드·행 오류·이력, 현재 결과·반영된 집계 행 조회와 쓰기.

묶음의 칸을 바꾸는 쓰기(파일 추가·교체·취소·만료·반영)는 먼저 묶음 행을 `FOR UPDATE`로 잠근다.
반영은 이어서 그 기간의 현재 결과 행을 `FOR UPDATE`로 잠근다(같은 기간 반영 직렬화, E6).
MariaDB `innodb_snapshot_isolation=ON`에서는 잠금 문장이 트랜잭션의 첫 문장이어야 1020 충돌을
피하므로(`app.core.db` 참고) 서비스는 앞선 조회 트랜잭션을 끝낸 뒤 잠금 조회로 시작한다.
"""

import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import ColumnElement, delete, func, insert, select, text, update
from sqlalchemy.orm import Session

from app.core.ids import uuid7
from app.raw_data.models import RawBin
from app.results.constants import (
    HISTORY_DETAIL_MAX,
    REASON_MAX,
    BatchAction,
    BatchStatus,
    ResultType,
    UploadStatus,
)
from app.results.models import (
    ResultActivePeriod,
    ResultBatch,
    ResultBatchHistory,
    ResultBinHourly,
    ResultBinLatest,
    ResultUpload,
    ResultUploadError,
)
from app.results.validation import RowError

INSERT_CHUNK_SIZE = 5_000
# 반영된 집계 행 모델(결과 종류별)
RESULT_ROW_MODELS: dict[ResultType, type[ResultBinLatest] | type[ResultBinHourly]] = {
    ResultType.BIN_LATEST: ResultBinLatest,
    ResultType.BIN_HOURLY: ResultBinHourly,
}
# 내용을 지우지 않는 업로드 상태: 대기 묶음의 칸, 기간의 현재 파일
CONTENT_KEPT_STATUSES = (UploadStatus.PENDING.value, UploadStatus.APPLIED.value)


def max_allowed_packet(db: Session) -> int:
    """DB가 받는 문장 하나의 최대 크기(바이트, `@@max_allowed_packet`)."""
    return int(db.scalar(text("SELECT @@max_allowed_packet")) or 0)


def bin_zones(db: Session) -> dict[str, str]:
    """원본 기준(raw_bins)의 {bin_id: zone_id}."""
    return {row.bin_id: row.zone_id for row in db.execute(select(RawBin.bin_id, RawBin.zone_id))}


# ---- 묶음 ----


def find_batch(db: Session, batch_id: uuid.UUID) -> ResultBatch | None:
    query = select(ResultBatch).where(ResultBatch.id == batch_id)
    return db.scalar(query.execution_options(populate_existing=True))


def lock_batch(db: Session, batch_id: uuid.UUID) -> ResultBatch | None:
    query = select(ResultBatch).where(ResultBatch.id == batch_id).with_for_update()
    return db.scalar(query.execution_options(populate_existing=True))


def open_batches(db: Session, owner_id: uuid.UUID, now: datetime) -> list[ResultBatch]:
    """본인의 만료 전 대기 묶음(생성 최신순, 같으면 ID 역순)."""
    query = (
        select(ResultBatch)
        .where(
            ResultBatch.owner_member_id == owner_id,
            ResultBatch.status == BatchStatus.PENDING.value,
            ResultBatch.expires_at > now,
        )
        .order_by(ResultBatch.created_at.desc(), ResultBatch.id.desc())
    )
    return list(db.scalars(query.execution_options(populate_existing=True)))


def latest_batch_from_ip(
    db: Session, ip_hash: str, since: datetime, *, lock: bool
) -> datetime | None:
    """같은 IP(해시)가 `since` 뒤에 만든 묶음 중 가장 늦은 생성 시각.

    `lock=True`면 그 범위를 잠근다(FOR UPDATE: 인덱스 간격 잠금). 같은 IP의 두 요청이 겹치면 한쪽이
    교착(1213)으로 롤백되고, 다시 시도할 때 먼저 커밋한 묶음을 본다.
    """
    query = select(ResultBatch.created_at).where(
        ResultBatch.created_ip_hash == ip_hash, ResultBatch.created_at > since
    )
    if lock:
        query = query.with_for_update()
    return max(db.scalars(query), default=None)


def lock_expired_batch_ids(db: Session, now: datetime) -> list[uuid.UUID]:
    """만료 시각이 지난 대기 묶음 ID(잠금)."""
    query = (
        select(ResultBatch.id)
        .where(ResultBatch.status == BatchStatus.PENDING.value, ResultBatch.expires_at <= now)
        .order_by(ResultBatch.id)
        .with_for_update()
    )
    return list(db.scalars(query))


def close_batches(
    db: Session, batch_ids: Sequence[uuid.UUID], status: BatchStatus, now: datetime
) -> None:
    db.execute(
        update(ResultBatch)
        .where(ResultBatch.id.in_(batch_ids))
        .values(status=status.value, closed_at=now)
        .execution_options(synchronize_session=False)
    )


# ---- 업로드 ----


def slot_uploads(db: Session, batch_id: uuid.UUID) -> dict[ResultType, ResultUpload]:
    """묶음의 칸: 종류별로 밀려나지(REPLACED) 않은 업로드."""
    query = (
        select(ResultUpload)
        .where(
            ResultUpload.batch_id == batch_id,
            ResultUpload.status != UploadStatus.REPLACED.value,
        )
        .order_by(ResultUpload.id)
    )
    uploads = db.scalars(query.execution_options(populate_existing=True))
    return {ResultType(upload.result_type): upload for upload in uploads}


def owned_upload(db: Session, upload_id: uuid.UUID, owner_id: uuid.UUID) -> ResultUpload | None:
    """그 관리자의 묶음에 속한 업로드."""
    query = (
        select(ResultUpload)
        .join(ResultBatch, ResultBatch.id == ResultUpload.batch_id)
        .where(ResultUpload.id == upload_id, ResultBatch.owner_member_id == owner_id)
    )
    return db.scalar(query)


def retire_upload(db: Session, upload_id: uuid.UUID, status: UploadStatus, now: datetime) -> None:
    """업로드 하나를 칸에서 빼고 파일 내용을 지운다(기록은 남김)."""
    db.execute(
        update(ResultUpload)
        .where(ResultUpload.id == upload_id)
        .values(status=status.value, content=None, content_deleted_at=now)
        .execution_options(synchronize_session=False)
    )


def retire_batch_uploads(
    db: Session, batch_ids: Sequence[uuid.UUID], status: UploadStatus, now: datetime
) -> None:
    """묶음의 칸에 있는 업로드를 `status`로 바꾸고, 묶음의 모든 파일 내용을 지운다."""
    db.execute(
        update(ResultUpload)
        .where(
            ResultUpload.batch_id.in_(batch_ids),
            ResultUpload.status == UploadStatus.PENDING.value,
        )
        .values(status=status.value)
        .execution_options(synchronize_session=False)
    )
    db.execute(
        update(ResultUpload)
        .where(ResultUpload.batch_id.in_(batch_ids), ResultUpload.content_deleted_at.is_(None))
        .values(content=None, content_deleted_at=now)
        .execution_options(synchronize_session=False)
    )


def uploads_by_ids(db: Session, upload_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, ResultUpload]:
    if not upload_ids:
        return {}
    query = select(ResultUpload).where(ResultUpload.id.in_(upload_ids))
    return {upload.id: upload for upload in db.scalars(query)}


def upload_contents(db: Session, upload_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, bytes | None]:
    """업로드의 파일 내용(지운 내용은 None)."""
    query = select(ResultUpload.id, ResultUpload.content).where(ResultUpload.id.in_(upload_ids))
    return {row.id: row.content for row in db.execute(query)}


def set_upload_status(db: Session, upload_ids: Sequence[uuid.UUID], status: UploadStatus) -> None:
    """상태만 바꾼다(내용은 그대로)."""
    db.execute(
        update(ResultUpload)
        .where(ResultUpload.id.in_(upload_ids))
        .values(status=status.value)
        .execution_options(synchronize_session=False)
    )


@dataclass(frozen=True)
class ContentTarget:
    upload_id: uuid.UUID
    batch_id: uuid.UUID


def stale_content_upload_ids(db: Session) -> list[uuid.UUID]:
    """대기 칸·현재 파일이 아닌데 내용이 남은 업로드(잠그지 않음, 후보 고르기)."""
    query = (
        select(ResultUpload.id)
        .where(
            ResultUpload.status.not_in(CONTENT_KEPT_STATUSES),
            ResultUpload.content.is_not(None),
        )
        .order_by(ResultUpload.id)
    )
    return list(db.scalars(query))


def lock_stale_contents(db: Session, upload_ids: Sequence[uuid.UUID]) -> list[ContentTarget]:
    """후보 중 아직 지울 내용이 남은 업로드를 잠그고(기본 키로, FOR UPDATE) 돌려준다."""
    if not upload_ids:
        return []
    query = (
        select(ResultUpload.id, ResultUpload.batch_id)
        .where(
            ResultUpload.id.in_(upload_ids),
            ResultUpload.status.not_in(CONTENT_KEPT_STATUSES),
            ResultUpload.content.is_not(None),
        )
        .order_by(ResultUpload.id)
        .with_for_update()
    )
    return [ContentTarget(row.id, row.batch_id) for row in db.execute(query)]


def clear_contents(db: Session, upload_ids: Sequence[uuid.UUID], now: datetime) -> None:
    """파일 내용을 지우고 삭제 시각을 남긴다(기록은 유지)."""
    db.execute(
        update(ResultUpload)
        .where(ResultUpload.id.in_(upload_ids))
        .values(content=None, content_deleted_at=now)
        .execution_options(synchronize_session=False)
    )


# ---- 현재 결과 ----


def lock_active_period(db: Session, period_start: datetime) -> ResultActivePeriod | None:
    """그 기간의 현재 결과 행을 잠근다(없으면 그 자리의 간격을 잠근다)."""
    query = (
        select(ResultActivePeriod)
        .where(ResultActivePeriod.period_start == period_start)
        .with_for_update()
    )
    return db.scalar(query.execution_options(populate_existing=True))


def find_active_period(db: Session, period_start: datetime) -> ResultActivePeriod | None:
    query = select(ResultActivePeriod).where(ResultActivePeriod.period_start == period_start)
    return db.scalar(query.execution_options(populate_existing=True))


def active_periods(db: Session) -> list[ResultActivePeriod]:
    """현재 결과가 있는 모든 기간(period_start 내림차순)."""
    query = select(ResultActivePeriod).order_by(ResultActivePeriod.period_start.desc())
    return list(db.scalars(query.execution_options(populate_existing=True)))


def active_upload_ids(active: ResultActivePeriod) -> dict[ResultType, uuid.UUID]:
    return {
        ResultType.BIN_LATEST: active.bin_latest_upload_id,
        ResultType.BIN_HOURLY: active.bin_hourly_upload_id,
    }


def active_fingerprints(db: Session, period_start: datetime) -> dict[ResultType, str | None]:
    """그 기간 현재 업로드의 정규화 내용 지문(결과 종류별). 현재 결과가 없으면 빈 사전."""
    active = find_active_period(db, period_start)
    if active is None:
        return {}
    ids = active_upload_ids(active)
    uploads = uploads_by_ids(db, list(ids.values()))
    return {
        result_type: uploads[upload_id].normalized_sha256
        for result_type, upload_id in ids.items()
        if upload_id in uploads
    }


# ---- 반영된 집계 행 ----


def delete_result_rows(db: Session, result_type: ResultType, period_start: datetime) -> None:
    model = RESULT_ROW_MODELS[result_type]
    db.execute(
        delete(model)
        .where(model.period_start == period_start)
        .execution_options(synchronize_session=False)
    )


def insert_result_rows(
    db: Session, result_type: ResultType, rows: Sequence[Mapping[str, Any]]
) -> None:
    """집계 행을 일괄 저장한다(각 행에 `id`·`upload_id`가 있어야 한다)."""
    table = RESULT_ROW_MODELS[result_type].__table__
    for start in range(0, len(rows), INSERT_CHUNK_SIZE):
        db.execute(insert(table), list(rows[start : start + INSERT_CHUNK_SIZE]))


@dataclass(frozen=True)
class RowPage[T]:
    rows: list[T]
    total: int


def search_result_rows[T: ResultBinLatest | ResultBinHourly](
    db: Session,
    model: type[T],
    conditions: Sequence[ColumnElement[bool]],
    order_by: Sequence[Any],
    *,
    offset: int,
    limit: int,
) -> RowPage[T]:
    total = db.scalar(select(func.count()).select_from(model).where(*conditions))
    page = select(model).where(*conditions).order_by(*order_by).offset(offset).limit(limit)
    return RowPage(rows=list(db.scalars(page)), total=int(total or 0))


# ---- 행 오류 ----


def insert_errors(db: Session, upload_id: uuid.UUID, errors: Sequence[RowError]) -> None:
    rows: list[dict[str, Any]] = [
        {
            "id": uuid7(),
            "upload_id": upload_id,
            "seq": seq,
            "source_row": error.row,
            "column_name": error.field,
            "reason": error.reason[:REASON_MAX],
            "raw_value": error.value,
        }
        for seq, error in enumerate(errors)
    ]
    for start in range(0, len(rows), INSERT_CHUNK_SIZE):
        db.execute(insert(ResultUploadError.__table__), rows[start : start + INSERT_CHUNK_SIZE])


def upload_errors(
    db: Session, upload_id: uuid.UUID, limit: int | None = None
) -> list[ResultUploadError]:
    """업로드의 행 오류(파일 행 순서). `limit`이 있으면 처음 그만큼."""
    query = (
        select(ResultUploadError)
        .where(ResultUploadError.upload_id == upload_id)
        .order_by(ResultUploadError.seq)
        .limit(limit)
    )
    return list(db.scalars(query))


# ---- 이력 ----


def add_history(
    db: Session,
    batch_id: uuid.UUID,
    action: BatchAction,
    now: datetime,
    *,
    actor_id: uuid.UUID | None,
    upload_id: uuid.UUID | None = None,
    detail: str | None = None,
) -> None:
    db.add(
        ResultBatchHistory(
            id=uuid7(),
            batch_id=batch_id,
            upload_id=upload_id,
            actor_member_id=actor_id,
            action=action.value,
            detail=None if detail is None else detail[:HISTORY_DETAIL_MAX],
            created_at=now,
        )
    )
