"""결과 업로드 서비스(명세 7.3절 '재활용 결과 파일 두 개의 대기·반영 상태', 6절, 8절).

업로드 순서(앞에서 걸리면 아무것도 저장하지 않는다)
1. 파일 이름·확장자(400 `VALIDATION_ERROR`·`UNSUPPORTED_FILE_TYPE`, field file)
2. `batch_id`가 있으면 요청자 본인의 대기 중이고 만료 전인 묶음인지(아니면 404
   `BATCH_NOT_FOUND`), 없으면 요청 횟수 제한(설정이 켜져 있으면 같은 IP의 새 묶음은 60초에 1번,
   넘으면 429 `RATE_LIMITED`와 `Retry-After`)
3. 파일 읽기·헤더(400, field file) -> 기준 기간(400 `INVALID_PERIOD`, row·field) -> 묶음 기간과
   대조(400 `PERIOD_MISMATCH`, row·field) -> 전체 행 검사(오류가 있어도 `valid: false`로 저장) ->
   저장 문장 크기가 DB `max_allowed_packet`을 넘으면 400 `FILE_TOO_LARGE`(field file). 크기 상한
   자체는 두지 않는다(L1). PyMySQL은 파일 내용을 16진 문자열로 보내므로 내용은 2배로 센다.
4. 한 트랜잭션으로 저장: 묶음을 잠그고(새 묶음이면 같은 IP 범위를 잠그고) 2의 조건을 다시 확인한
   뒤 업로드·행 오류·이력을 쓴다. 같은 칸에 이미 파일이 있으면 이전 업로드를 `REPLACED`로 바꾸고
   파일 내용을 즉시 지운다(기록은 남김).

묶음은 관리자별이고 결과 종류별 칸이 하나씩 있다. 두 칸이 모두 차 있고 둘 다 유효하면 `ready`다
(반영은 `app.results.apply`). 만료 시각이 지난 묶음은 주기 작업이 돌기 전에도 업로드·조회·취소에서
404다(취소·반영·superseded된 묶음도 만료 시각이 지나면 조회 404). 취소·만료하면 묶음의 파일 내용을
모두 지운다. 묶음 생성·파일 추가·교체·취소·만료는 이력에 남긴다.

묶음 보기의 파일 칸에는 `same_as_active`가 있다: 유효한 업로드이고 그 기간·종류의 현재 업로드가
있으면 정규화 내용 지문이 같은지(반영하면 집계 행을 재사용하는지), 아니면 null.
"""

import csv
import hashlib
import io
import json
import logging
import math
import uuid
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.orm import Session

from app.core.db import get_sessionmaker, retry_on_conflict
from app.core.errors import (
    AppError,
    BadRequestError,
    ErrorCode,
    NotFoundError,
    TooManyRequestsError,
)
from app.core.ids import uuid7
from app.core.kst import format_kst_datetime, now_kst
from app.core.security import client_ip_hmac
from app.members.models import Member
from app.results import repository
from app.results.constants import (
    BATCH_TTL,
    ERRORS_SHOWN,
    FILE_NAME_MAX,
    RATE_LIMIT_WINDOW,
    RESULT_TYPE_ORDER,
    UPLOAD_STATEMENT_OVERHEAD,
    BatchAction,
    BatchStatus,
    FileFormat,
    ResultType,
    UploadStatus,
)
from app.results.models import ResultBatch, ResultUpload
from app.results.reader import FILE_FIELD, base_name, file_format_of, read_result_file
from app.results.schemas import (
    ResultBatchFiles,
    ResultBatchListResponse,
    ResultBatchState,
    ResultBatchView,
    ResultUploadErrorItem,
    ResultUploadView,
)
from app.results.validation import Period, ValidationResult, validate_result

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class UploadRequest:
    result_type: ResultType
    pin_name: str
    file_name: str  # 클라이언트가 보낸 이름(경로가 붙어 있을 수 있음)
    content: bytes
    batch_id: uuid.UUID | None


# ---- 묶음 상태 ----


def _is_open(batch: ResultBatch | None, owner_id: uuid.UUID, now: datetime) -> bool:
    """요청자 본인의 대기 중이고 만료 전인 묶음(파일을 더하거나 취소할 수 있음)."""
    return (
        batch is not None
        and batch.owner_member_id == owner_id
        and batch.status == BatchStatus.PENDING.value
        and batch.expires_at > now
    )


def _is_visible(batch: ResultBatch | None, owner_id: uuid.UUID, now: datetime) -> bool:
    """조회할 수 있는 묶음: 본인의 만료 시각 전 묶음(대기·취소·반영·superseded).

    만료 시각이 지나면 상태와 관계없이 404다(만료 작업이 `EXPIRED`로 바꾸기 전에도).
    """
    return (
        batch is not None
        and batch.owner_member_id == owner_id
        and batch.status != BatchStatus.EXPIRED.value
        and batch.expires_at > now
    )


def _batch_not_found() -> NotFoundError:
    return NotFoundError(code=ErrorCode.BATCH_NOT_FOUND)


def _ensure_same_period(batch: ResultBatch, period: Period) -> None:
    """파일 기간이 묶음 기간과 다르면 400 `PERIOD_MISMATCH`(시작이 같으면 field period_end)."""
    if batch.period_start == period.start and batch.period_end == period.end:
        return
    field = "period_start" if batch.period_start != period.start else "period_end"
    file_period = f"{format_kst_datetime(period.start)} ~ {format_kst_datetime(period.end)}"
    batch_period = (
        f"{format_kst_datetime(batch.period_start)} ~ {format_kst_datetime(batch.period_end)}"
    )
    raise BadRequestError(
        f"파일의 기준 기간({file_period})이 묶음의 기간({batch_period})과 다릅니다. "
        "같은 기간의 파일을 올리세요.",
        code=ErrorCode.PERIOD_MISMATCH,
        field=field,
        row=period.row,
    )


def _retry_after(latest: datetime | None, now: datetime) -> int | None:
    """같은 IP의 마지막 새 묶음 뒤 60초가 안 지났으면 남은 초(1 이상), 지났으면 None."""
    if latest is None:
        return None
    remaining = (latest + RATE_LIMIT_WINDOW - now).total_seconds()
    return max(1, math.ceil(remaining)) if remaining > 0 else None


def _ensure_rate(db: Session, ip_hash: str, now: datetime, *, lock: bool) -> None:
    latest = repository.latest_batch_from_ip(db, ip_hash, now - RATE_LIMIT_WINDOW, lock=lock)
    wait = _retry_after(latest, now)
    if wait is not None:
        raise TooManyRequestsError(headers={"Retry-After": str(wait)})


# ---- 묶음 보기 ----


def _same_as_active(upload: ResultUpload, active_fingerprint: str | None) -> bool | None:
    """유효한 업로드이고 그 기간·종류의 현재 업로드가 있으면 지문 비교 결과, 아니면 None."""
    if not upload.is_valid or upload.normalized_sha256 is None or active_fingerprint is None:
        return None
    return upload.normalized_sha256 == active_fingerprint


def _upload_view(
    db: Session, upload: ResultUpload, active_fingerprint: str | None
) -> ResultUploadView:
    errors = repository.upload_errors(db, upload.id, ERRORS_SHOWN)
    return ResultUploadView(
        upload_id=upload.id,
        result_type=ResultType(upload.result_type),
        pin_name=upload.pin_name,
        file_name=upload.file_name,
        file_format=FileFormat(upload.file_format),
        uploaded_at=upload.uploaded_at,
        exported_at=upload.exported_at,
        row_count=upload.row_count,
        valid=upload.is_valid,
        error_count=upload.error_count,
        errors=[
            ResultUploadErrorItem(
                row=error.source_row, field=error.column_name, reason=error.reason
            )
            for error in errors
        ],
        preview_rows=json.loads(upload.preview_json),
        same_as_active=_same_as_active(upload, active_fingerprint),
    )


def batch_view(db: Session, batch: ResultBatch) -> ResultBatchView:
    uploads = repository.slot_uploads(db, batch.id)
    active = repository.active_fingerprints(db, batch.period_start)
    views = {
        result_type: _upload_view(db, upload, active.get(result_type))
        for result_type, upload in uploads.items()
    }
    ready = (
        batch.status == BatchStatus.PENDING.value
        and len(uploads) == len(RESULT_TYPE_ORDER)
        and all(upload.is_valid for upload in uploads.values())
    )
    return ResultBatchView(
        batch_id=batch.id,
        status=ResultBatchState(batch.status.lower()),
        period_start=batch.period_start,
        period_end=batch.period_end,
        created_at=batch.created_at,
        expires_at=batch.expires_at,
        ready=ready,
        missing=[result_type for result_type in RESULT_TYPE_ORDER if result_type not in uploads],
        files=ResultBatchFiles(
            bin_latest=views.get(ResultType.BIN_LATEST),
            bin_hourly=views.get(ResultType.BIN_HOURLY),
        ),
    )


def get_batch(db: Session, member: Member, batch_id: uuid.UUID, now: datetime) -> ResultBatchView:
    batch = repository.find_batch(db, batch_id)
    if not _is_visible(batch, member.id, now):
        raise _batch_not_found()
    assert batch is not None
    return batch_view(db, batch)


def list_batches(db: Session, member: Member, now: datetime) -> ResultBatchListResponse:
    batches = repository.open_batches(db, member.id, now)
    return ResultBatchListResponse(batches=[batch_view(db, batch) for batch in batches])


# ---- 업로드 ----


def _file_name(raw: str) -> str:
    name = base_name(raw).strip()
    if not name:
        raise BadRequestError(
            "파일을 선택하세요.", code=ErrorCode.VALIDATION_ERROR, field=FILE_FIELD
        )
    if len(name) > FILE_NAME_MAX:
        raise BadRequestError(
            f"파일 이름은 {FILE_NAME_MAX}자 이하여야 합니다.",
            code=ErrorCode.VALIDATION_ERROR,
            field=FILE_FIELD,
        )
    return name


def _describe(upload: ResultUpload) -> str:
    return (
        f"{upload.result_type} {upload.file_format} rows={upload.row_count} "
        f"errors={upload.error_count} upload={upload.id}"
    )


def _new_upload(
    batch: ResultBatch,
    member_id: uuid.UUID,
    request: UploadRequest,
    file_name: str,
    file_format: FileFormat,
    exported_at: datetime | None,
    result: ValidationResult,
    preview_json: str,
    now: datetime,
) -> ResultUpload:
    return ResultUpload(
        id=uuid7(),
        batch_id=batch.id,
        result_type=request.result_type.value,
        pin_name=request.pin_name,
        file_name=file_name,
        file_format=file_format.value,
        content=request.content,
        content_sha256=hashlib.sha256(request.content).hexdigest(),
        normalized_sha256=result.fingerprint,
        uploaded_at=now,
        uploaded_by_member_id=member_id,
        exported_at=exported_at,
        period_start=result.period.start,
        period_end=result.period.end,
        row_count=result.row_count,
        error_count=len(result.errors),
        is_valid=not result.errors,
        status=UploadStatus.PENDING.value,
        preview_json=preview_json,
    )


def _ensure_storable(db: Session, content: bytes, preview_json: str) -> None:
    """업로드 저장 문장이 DB `max_allowed_packet`을 넘으면 400 `FILE_TOO_LARGE`(field file).

    PyMySQL은 바이트 값을 16진 문자열로 보내므로 파일 내용은 2배, 미리보기 JSON도 이스케이프로 늘 수
    있어 2배로 세고, 나머지 열과 SQL 문의 여유분을 더한다.
    """
    needed = 2 * len(content) + 2 * len(preview_json.encode("utf-8")) + UPLOAD_STATEMENT_OVERHEAD
    limit = repository.max_allowed_packet(db)
    if needed > limit:
        raise BadRequestError(
            f"파일이 너무 커서 DB에 저장할 수 없습니다(파일 {len(content):,}바이트, 저장 문장 약 "
            f"{needed:,}바이트 > DB max_allowed_packet {limit:,}바이트). "
            "MariaDB max_allowed_packet을 늘린 뒤 다시 올리세요(readMe 참고).",
            code=ErrorCode.FILE_TOO_LARGE,
            field=FILE_FIELD,
        )


def upload_result(
    db: Session,
    member: Member,
    request: UploadRequest,
    *,
    client_ip: str | None,
    rate_limit_enabled: bool,
    now: datetime,
) -> ResultBatchView:
    """결과 파일을 검사해 대기 묶음에 넣는다(201 묶음 보기). 실패하면 아무것도 저장하지 않는다."""
    # 롤백하면 세션의 객체가 만료되므로(다시 읽는 조회가 잠금보다 앞서지 않게) ID를 먼저 잡아 둔다.
    member_id = member.id
    ip_hash = client_ip_hmac(client_ip) if client_ip else None
    limit_by_ip = rate_limit_enabled and ip_hash is not None and request.batch_id is None
    try:
        file_name = _file_name(request.file_name)
        file_format = file_format_of(file_name)
        batch: ResultBatch | None = None
        if request.batch_id is not None:
            batch = repository.find_batch(db, request.batch_id)
            if not _is_open(batch, member_id, now):
                raise _batch_not_found()
        elif limit_by_ip:
            assert ip_hash is not None
            _ensure_rate(db, ip_hash, now, lock=False)

        sheet = read_result_file(request.content, file_format, request.result_type)
        result = validate_result(request.result_type, sheet.rows, repository.bin_zones(db))
        if batch is not None:
            _ensure_same_period(batch, result.period)
        preview_json = json.dumps(result.preview, ensure_ascii=False)
        _ensure_storable(db, request.content, preview_json)
        # 조회 트랜잭션을 끝낸다: 저장 트랜잭션은 잠금 조회로 시작해야 한다(스냅숏 충돌 방지).
        db.rollback()

        def store() -> ResultBatch:
            if request.batch_id is not None:
                target = repository.lock_batch(db, request.batch_id)
                if not _is_open(target, member_id, now):
                    raise _batch_not_found()
                assert target is not None
                _ensure_same_period(target, result.period)
                previous = repository.slot_uploads(db, target.id).get(request.result_type)
            else:
                if limit_by_ip:
                    assert ip_hash is not None
                    _ensure_rate(db, ip_hash, now, lock=True)
                target = ResultBatch(
                    id=uuid7(),
                    owner_member_id=member_id,
                    period_start=result.period.start,
                    period_end=result.period.end,
                    status=BatchStatus.PENDING.value,
                    created_at=now,
                    expires_at=now + BATCH_TTL,
                    created_ip_hash=ip_hash,
                )
                db.add(target)
                db.flush()
                repository.add_history(
                    db,
                    target.id,
                    BatchAction.CREATE,
                    now,
                    actor_id=member_id,
                    detail=f"period={format_kst_datetime(result.period.start)}"
                    f"~{format_kst_datetime(result.period.end)}",
                )
                previous = None
            upload = _new_upload(
                target,
                member_id,
                request,
                file_name,
                file_format,
                sheet.exported_at,
                result,
                preview_json,
                now,
            )
            db.add(upload)
            db.flush()
            repository.insert_errors(db, upload.id, result.errors)
            if previous is None:
                action, detail = BatchAction.ADD_FILE, _describe(upload)
            else:
                repository.retire_upload(db, previous.id, UploadStatus.REPLACED, now)
                action, detail = (
                    BatchAction.REPLACE_FILE,
                    f"{_describe(upload)} replaced={previous.id}",
                )
            repository.add_history(
                db, target.id, action, now, actor_id=member_id, upload_id=upload.id, detail=detail
            )
            db.commit()
            return target

        stored = retry_on_conflict(db, store, label="결과 업로드")
    except AppError:
        db.rollback()
        raise
    logger.info(
        "결과 업로드: batch=%s type=%s format=%s rows=%d errors=%d",
        stored.id,
        request.result_type.value,
        file_format.value,
        result.row_count,
        len(result.errors),
    )
    return batch_view(db, stored)


# ---- 취소·만료 ----


def cancel_batch(
    db: Session, member: Member, batch_id: uuid.UUID, now: datetime
) -> ResultBatchView:
    """본인의 대기 묶음을 취소하고 파일 내용을 모두 지운다. 대기 중이 아니거나 만료된 묶음은 404."""
    member_id = member.id
    # 인증·권한 조회 트랜잭션을 끝내고 잠금 조회로 새 트랜잭션을 시작한다(스냅숏 충돌 방지).
    db.rollback()

    def cancel() -> ResultBatch:
        batch = repository.lock_batch(db, batch_id)
        if not _is_open(batch, member_id, now):
            raise _batch_not_found()
        assert batch is not None
        repository.retire_batch_uploads(db, [batch.id], UploadStatus.CANCELLED, now)
        batch.status = BatchStatus.CANCELLED.value
        batch.closed_at = now
        repository.add_history(db, batch.id, BatchAction.CANCEL, now, actor_id=member_id)
        db.commit()
        return batch

    try:
        batch = retry_on_conflict(db, cancel, label="묶음 취소")
    except AppError:
        db.rollback()
        raise
    return batch_view(db, batch)


def expire_stale_batches(db: Session, now: datetime) -> int:
    """만료 시각이 지난 대기 묶음을 `EXPIRED`로 바꾸고 파일 내용을 지운다(멱등). 바꾼 묶음 수."""

    def expire() -> int:
        batch_ids = repository.lock_expired_batch_ids(db, now)
        if batch_ids:
            repository.retire_batch_uploads(db, batch_ids, UploadStatus.EXPIRED, now)
            repository.close_batches(db, batch_ids, BatchStatus.EXPIRED, now)
            for batch_id in batch_ids:
                repository.add_history(db, batch_id, BatchAction.EXPIRE, now, actor_id=None)
        db.commit()
        return len(batch_ids)

    return retry_on_conflict(db, expire, label="대기 묶음 만료")


def expire_batches_job() -> None:
    """`app.jobs`가 `exclusive_job`으로 등록하는 주기 작업."""
    with get_sessionmaker()() as db:
        count = expire_stale_batches(db, now_kst())
    logger.info("만료된 대기 묶음 폐기: %d개", count)


# ---- 오류 행 CSV ----

ERROR_CSV_HEADER = ("row", "field", "reason", "value")
# Excel이 수식으로 해석하는 첫 글자(CSV 수식 주입 방지)
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")
UTF8_BOM = "\ufeff"  # Excel이 UTF-8로 열도록 붙이는 BOM


def _csv_cell(value: str | None) -> str:
    if value is None:
        return ""
    return f"'{value}" if value.startswith(_FORMULA_PREFIXES) else value


@dataclass(frozen=True)
class ErrorCsv:
    file_name: str
    content: bytes


def error_csv(db: Session, member: Member, upload_id: uuid.UUID) -> ErrorCsv:
    """업로드의 모든 행 오류를 CSV(UTF-8 BOM, 헤더 `row,field,reason,value`, 파일 행 순서)로."""
    upload = repository.owned_upload(db, upload_id, member.id)
    if upload is None:
        raise NotFoundError("업로드를 찾을 수 없습니다.")
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(ERROR_CSV_HEADER)
    for error in repository.upload_errors(db, upload.id):
        writer.writerow(
            [
                error.source_row,
                _csv_cell(error.column_name),
                _csv_cell(error.reason),
                _csv_cell(error.raw_value),
            ]
        )
    return ErrorCsv(
        file_name=f"{upload.result_type}_errors_{upload.id}.csv",
        content=(UTF8_BOM + buffer.getvalue()).encode("utf-8"),
    )
