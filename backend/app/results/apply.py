"""결과 묶음 반영과 이전 파일 내용 삭제(명세 7.3절 '반영'·'재반영'·'최신 Excel 표시와 이전 업로드
기록'·'재활용 결과 파일 두 개의 대기·반영 상태'·'학생이 구현할 Excel 반영 프로세스', 6절 E5·E6,
8절 '반영·재반영').

반영(한 DB 트랜잭션. 잠금 충돌 1020·1205·1213은 `retry_on_conflict`가 롤백하고 처음부터 다시 한다)
1. 묶음 행을 잠근다(`FOR UPDATE`, 트랜잭션의 첫 문장). 본인의 만료 전 대기 묶음이 아니면 404
   `BATCH_NOT_FOUND`.
2. 그 기간의 현재 결과 행을 잠근다(`FOR UPDATE`, 행이 없으면 그 자리의 간격 잠금). 같은 기간의
   반영은 여기서 직렬화된다(E6). 같은 기간의 첫 반영 두 개가 겹치면 현재 결과 행을 넣을 때 한쪽이
   교착(1213)으로 롤백되고, 다시 시도할 때 먼저 커밋한 결과를 본다.
3. 두 칸이 모두 차 있고 둘 다 유효해야 한다. 아니면 400 `BATCH_NOT_READY`(빈 칸·오류가 있는 결과
   종류를 메시지에).
4. 묶음 순서 키 = 묶음의 두 업로드 중 늦은 쪽의 (서버 업로드 시각, 업로드 ID)(두 번째 유효 파일이
   도착한 시각, 같은 초면 UUID v7 업로드 ID 순서). 현재 결과의 키가 더 크면 현재 결과를 바꾸지 않고
   outcome `superseded`: 묶음 `SUPERSEDED`, 두 업로드 `SUPERSEDED`·파일 내용 삭제, 이력만 남긴다.
5. 저장된 두 파일 내용을 다시 읽어 업로드 검사를 다시 한다(현재 raw_bins 기준). 오류가 생기면 400
   `BATCH_NOT_READY`이고 아무것도 바꾸지 않는다.
6. 현재 결과 행을 쓴다(없으면 새로). 결과 종류별로 새 업로드의 정규화 내용 지문이 현재
   업로드와 같으면 집계 행을 그대로 두고(행 ID 불변, `reused`), 다르면 그 기간·종류의 집계 행을
   지우고 새 행을 일괄 저장한다. 두 종류 모두 재사용이면 outcome `already_applied`('이미 반영됨'),
   아니면 `applied`.
7. 묶음 `APPLIED`, 두 업로드 `APPLIED`(현재 파일), 밀려난 이전 현재 업로드 `SUPERSEDED`(내용은 아직
   남김). 이력 `APPLY`와 재사용한 종류마다 `REUSE`. 커밋.
   중간에 실패하면 전체를 롤백한다: 현재 결과·집계 행·이전 파일 내용이 그대로이고 묶음은 대기 중이라
   다시 반영할 수 있다. 다른 기간의 결과와 원본 CSV 테이블은 건드리지 않는다.

이전 파일 내용 삭제(D6): 전환을 커밋한 뒤 별도 트랜잭션에서 밀려난 업로드의 내용을 지우고
`content_deleted_at`과 이력 `DELETE_CONTENT`를 남긴다. 이 단계가 실패해도 반영 응답은 성공이고, 주기
작업 `result_content_cleanup`(10분마다)이 대기 칸(PENDING)·현재 파일(APPLIED)이 아닌데 내용이 남은
업로드의 내용을 지운다(여러 번 실행해도 결과가 같음). 현재 파일의 내용은 지우지 않는다.
"""

import logging
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.db import get_sessionmaker, retry_on_conflict
from app.core.errors import BadRequestError, ErrorCode
from app.core.ids import uuid7
from app.core.kst import format_kst_datetime, now_kst, parse_kst_text
from app.members.models import Member
from app.results import repository
from app.results.constants import (
    COUNT_MAX,
    RESULT_TYPE_ORDER,
    ApplyOutcome,
    BatchAction,
    BatchStatus,
    FileFormat,
    ResultType,
    UploadStatus,
)
from app.results.models import ResultActivePeriod, ResultBatch, ResultUpload
from app.results.reader import read_result_file
from app.results.schemas import ResultApplyFile, ResultApplyResponse
from app.results.service import _batch_not_found, _is_open, batch_view
from app.results.validation import ValidationResult, validate_result

logger = logging.getLogger(__name__)

OrderKey = tuple[datetime, uuid.UUID]


@dataclass(frozen=True)
class _Applied:
    batch: ResultBatch
    outcome: ApplyOutcome
    files: list[ResultApplyFile]
    displaced: list[uuid.UUID]  # 현재 파일에서 밀려난 이전 업로드(커밋 뒤 내용 삭제)


def _not_ready(message: str) -> BadRequestError:
    return BadRequestError(message, code=ErrorCode.BATCH_NOT_READY)


def _ensure_ready(uploads: Mapping[ResultType, ResultUpload]) -> None:
    """두 칸이 모두 차 있고 둘 다 유효하지 않으면 400 `BATCH_NOT_READY`."""
    missing = [result_type.value for result_type in RESULT_TYPE_ORDER if result_type not in uploads]
    invalid = [
        f"{result_type.value}(오류 {uploads[result_type].error_count}건)"
        for result_type in RESULT_TYPE_ORDER
        if result_type in uploads and not uploads[result_type].is_valid
    ]
    if not missing and not invalid:
        return
    parts: list[str] = []
    if missing:
        parts.append(f"빈 칸: {', '.join(missing)}")
    if invalid:
        parts.append(f"오류가 있는 파일: {', '.join(invalid)}")
    raise _not_ready(
        f"묶음을 반영할 수 없습니다({'; '.join(parts)}). "
        "두 결과 파일을 모두 올리고 오류를 고친 뒤 다시 반영하세요."
    )


def order_key(uploads: Mapping[ResultType, ResultUpload]) -> OrderKey:
    """묶음 순서 키: 두 업로드 중 늦은 쪽의 (서버 업로드 시각, 업로드 ID)."""
    return max((upload.uploaded_at, upload.id) for upload in uploads.values())


def _active_key(active: ResultActivePeriod) -> OrderKey:
    return (active.order_uploaded_at, active.order_upload_id)


def _describe_key(key: OrderKey) -> str:
    return f"{format_kst_datetime(key[0])}/{key[1]}"


# ---- 다시 검사 ----


def _revalidate(
    db: Session, batch: ResultBatch, uploads: Mapping[ResultType, ResultUpload]
) -> dict[ResultType, ValidationResult]:
    """저장된 두 파일 내용을 다시 읽어 검사한다(현재 raw_bins 기준).

    오류가 생기면 400 `BATCH_NOT_READY`다.
    """
    contents = repository.upload_contents(db, [upload.id for upload in uploads.values()])
    bins = repository.bin_zones(db)
    results: dict[ResultType, ValidationResult] = {}
    for result_type in RESULT_TYPE_ORDER:
        upload = uploads[result_type]
        content = contents.get(upload.id)
        if content is None:
            raise _not_ready(f"{result_type.value} 파일 내용이 없습니다. 파일을 다시 올리세요.")
        try:
            sheet = read_result_file(content, FileFormat(upload.file_format), result_type)
            result = validate_result(result_type, sheet.rows, bins)
        except BadRequestError as exc:
            raise _not_ready(
                f"{result_type.value} 파일을 다시 검사하지 못했습니다({exc.message}). "
                "파일을 다시 올리세요."
            ) from None
        if result.errors:
            first = result.errors[0]
            raise _not_ready(
                f"{result_type.value} 파일을 다시 검사했더니 오류가 {len(result.errors)}건 있습니다"
                f"(처음 오류: {first.row}행 {first.field or '-'} {first.reason}). "
                "원본 기준(master)을 확인하고 파일을 고쳐 다시 올리세요."
            )
        if (result.period.start, result.period.end) != (batch.period_start, batch.period_end):
            raise _not_ready(f"{result_type.value} 파일의 기준 기간이 묶음의 기간과 다릅니다.")
        results[result_type] = result
    return results


# ---- 집계 행 ----


def _when(value: str | None) -> datetime | None:
    if value is None:
        return None
    parsed = parse_kst_text(value)
    assert parsed is not None  # 검사를 통과한 정규화 값은 KST 문자열이다
    return parsed


def _required_when(value: str | None) -> datetime:
    parsed = _when(value)
    assert parsed is not None
    return parsed


def _decimal(value: str | None) -> Decimal | None:
    return None if value is None else Decimal(value)


def _count(result_type: ResultType, name: str, value: str | None) -> int:
    assert value is not None
    count = int(Decimal(value))
    if count > COUNT_MAX:
        raise _not_ready(
            f"{result_type.value}의 {name} 값({value})이 저장할 수 있는 범위"
            f"({COUNT_MAX})를 넘습니다."
        )
    return count


def _latest_row(values: Mapping[str, str | None], upload_id: uuid.UUID) -> dict[str, Any]:
    flag = values["is_over_threshold"]
    return {
        "id": uuid7(),
        "period_start": _required_when(values["period_start"]),
        "period_end": _required_when(values["period_end"]),
        "zone_id": values["zone_id"],
        "zone_name": values["zone_name"],
        "bin_id": values["bin_id"],
        "bin_name": values["bin_name"],
        "bin_type": values["bin_type"],
        "measured_at": _when(values["measured_at"]),
        "last_collected_at": _when(values["last_collected_at"]),
        "fill_pct": _decimal(values["fill_pct"]),  # 미확인은 NULL(0으로 바꾸지 않음)
        "threshold_pct": _decimal(values["threshold_pct"]),
        "is_over_threshold": None if flag is None else int(Decimal(flag)),
        "upload_id": upload_id,
    }


def _hourly_row(values: Mapping[str, str | None], upload_id: uuid.UUID) -> dict[str, Any]:
    kind = ResultType.BIN_HOURLY
    return {
        "id": uuid7(),
        "period_start": _required_when(values["period_start"]),
        "period_end": _required_when(values["period_end"]),
        "zone_id": values["zone_id"],
        "zone_name": values["zone_name"],
        "bin_id": values["bin_id"],
        "bin_name": values["bin_name"],
        "hour_start": _required_when(values["hour_start"]),
        "measurement_count": _count(kind, "measurement_count", values["measurement_count"]),
        "over_count": _count(kind, "over_count", values["over_count"]),
        "avg_fill_pct": _decimal(values["avg_fill_pct"]),
        "upload_id": upload_id,
    }


def result_rows(
    result_type: ResultType, rows: Sequence[Mapping[str, str | None]], upload_id: uuid.UUID
) -> list[dict[str, Any]]:
    """검사를 통과한 정규화 값 -> 집계 테이블 행(시각은 KST `datetime`, 수치는 `Decimal`·정수)."""
    build = _latest_row if result_type is ResultType.BIN_LATEST else _hourly_row
    return [build(values, upload_id) for values in rows]


# ---- 반영 ----


def _supersede(
    db: Session,
    batch: ResultBatch,
    active: ResultActivePeriod,
    key: OrderKey,
    member_id: uuid.UUID,
    now: datetime,
) -> _Applied:
    """더 최신 묶음이 이미 반영됨: 현재 결과는 그대로 두고 이 묶음의 파일 내용을 지운다."""
    repository.retire_batch_uploads(db, [batch.id], UploadStatus.SUPERSEDED, now)
    batch.status = BatchStatus.SUPERSEDED.value
    batch.closed_at = now
    repository.add_history(
        db,
        batch.id,
        BatchAction.SUPERSEDE,
        now,
        actor_id=member_id,
        detail=f"key={_describe_key(key)} active_batch={active.batch_id} "
        f"active_key={_describe_key(_active_key(active))}",
    )
    db.commit()
    return _Applied(batch, ApplyOutcome.SUPERSEDED, [], [])


def _write_active(
    db: Session,
    batch: ResultBatch,
    active: ResultActivePeriod | None,
    uploads: Mapping[ResultType, ResultUpload],
    key: OrderKey,
    member_id: uuid.UUID,
    now: datetime,
) -> None:
    """기간의 현재 결과를 이 묶음으로 바꾼다(없으면 새 행)."""
    values: dict[str, Any] = {
        "period_end": batch.period_end,
        "batch_id": batch.id,
        "bin_latest_upload_id": uploads[ResultType.BIN_LATEST].id,
        "bin_hourly_upload_id": uploads[ResultType.BIN_HOURLY].id,
        "order_uploaded_at": key[0],
        "order_upload_id": key[1],
        "applied_at": now,
        "applied_by_member_id": member_id,
    }
    if active is None:
        db.add(ResultActivePeriod(id=uuid7(), period_start=batch.period_start, **values))
    else:
        for name, value in values.items():
            setattr(active, name, value)
    # 같은 기간의 첫 반영 두 개가 겹치면 여기서 교착(1213) -> retry_on_conflict가 다시 시도한다.
    db.flush()


def _switch(
    db: Session,
    batch: ResultBatch,
    active: ResultActivePeriod | None,
    uploads: Mapping[ResultType, ResultUpload],
    key: OrderKey,
    member_id: uuid.UUID,
    now: datetime,
) -> _Applied:
    """집계 행 저장(또는 재사용)과 현재 결과 전환. 커밋까지 한다."""
    results = _revalidate(db, batch, uploads)
    previous_ids = repository.active_upload_ids(active) if active is not None else {}
    previous = repository.uploads_by_ids(db, list(previous_ids.values()))
    _write_active(db, batch, active, uploads, key, member_id, now)

    files: list[ResultApplyFile] = []
    written: dict[ResultType, str] = {}
    for result_type in RESULT_TYPE_ORDER:
        upload = uploads[result_type]
        previous_id = previous_ids.get(result_type)
        current = previous.get(previous_id) if previous_id is not None else None
        reused = current is not None and current.normalized_sha256 == upload.normalized_sha256
        if reused:
            assert current is not None
            written[result_type] = f"reused(previous={current.id})"
        else:
            rows = result_rows(result_type, results[result_type].rows, upload.id)
            repository.delete_result_rows(db, result_type, batch.period_start)
            repository.insert_result_rows(db, result_type, rows)
            written[result_type] = f"rows={len(rows)}"
        files.append(ResultApplyFile(result_type=result_type, reused=reused))

    new_ids = [uploads[result_type].id for result_type in RESULT_TYPE_ORDER]
    displaced = [upload_id for upload_id in previous_ids.values() if upload_id not in new_ids]
    repository.set_upload_status(db, new_ids, UploadStatus.APPLIED)
    if displaced:
        repository.set_upload_status(db, displaced, UploadStatus.SUPERSEDED)
    batch.status = BatchStatus.APPLIED.value
    batch.closed_at = now

    outcome = (
        ApplyOutcome.ALREADY_APPLIED if all(file.reused for file in files) else ApplyOutcome.APPLIED
    )
    detail = " ".join(
        [
            f"outcome={outcome.value}",
            *(f"{result_type.value}:{written[result_type]}" for result_type in RESULT_TYPE_ORDER),
            f"key={_describe_key(key)}",
            f"displaced={','.join(str(upload_id) for upload_id in displaced) or '-'}",
        ]
    )
    repository.add_history(db, batch.id, BatchAction.APPLY, now, actor_id=member_id, detail=detail)
    for file in files:
        if file.reused:
            upload = uploads[file.result_type]
            repository.add_history(
                db,
                batch.id,
                BatchAction.REUSE,
                now,
                actor_id=member_id,
                upload_id=upload.id,
                detail=f"{file.result_type.value} {written[file.result_type]} "
                f"normalized_sha256={upload.normalized_sha256}",
            )
    db.commit()
    return _Applied(batch, outcome, files, displaced)


def apply_batch(
    db: Session, member: Member, batch_id: uuid.UUID, now: datetime
) -> ResultApplyResponse:
    """본인의 준비된 대기 묶음을 그 기간의 현재 결과로 반영한다(모듈 설명 참고)."""
    member_id = member.id
    # 인증·권한 조회 트랜잭션을 끝내고 잠금 조회로 새 트랜잭션을 시작한다(스냅숏 충돌 방지).
    db.rollback()

    def apply() -> _Applied:
        batch = repository.lock_batch(db, batch_id)
        if not _is_open(batch, member_id, now):
            raise _batch_not_found()
        assert batch is not None
        active = repository.lock_active_period(db, batch.period_start)
        uploads = repository.slot_uploads(db, batch.id)
        _ensure_ready(uploads)
        key = order_key(uploads)
        if active is not None and _active_key(active) > key:
            return _supersede(db, batch, active, key, member_id, now)
        return _switch(db, batch, active, uploads, key, member_id, now)

    try:
        applied = retry_on_conflict(db, apply, label="결과 반영")
    except Exception:
        # 앱 오류(404·400)와 저장 중 예외 모두: 전체를 롤백해 현재 결과·집계 행·파일 내용을
        # 유지한다.
        db.rollback()
        raise
    logger.info(
        "결과 반영: batch=%s period=%s outcome=%s files=%s",
        applied.batch.id,
        format_kst_datetime(applied.batch.period_start),
        applied.outcome.value,
        ",".join(
            f"{file.result_type.value}:{'reused' if file.reused else 'new'}"
            for file in applied.files
        ),
    )
    if applied.displaced:
        _delete_displaced_contents(db, applied.displaced, member_id, now)
    return ResultApplyResponse(
        outcome=applied.outcome, batch=batch_view(db, applied.batch), files=applied.files
    )


# ---- 이전 파일 내용 삭제 ----


def _delete_displaced_contents(
    db: Session, upload_ids: Sequence[uuid.UUID], member_id: uuid.UUID, now: datetime
) -> None:
    """전환 커밋 뒤 밀려난 업로드의 내용을 지운다. 실패해도 반영은 성공(주기 작업이 다시 지움)."""
    try:
        delete_superseded_contents(db, now, upload_ids=upload_ids, actor_id=member_id)
    except Exception:  # 어떤 실패든 반영 응답은 성공이다(내용은 주기 작업이 지운다)
        db.rollback()
        logger.warning(
            "이전 업로드 파일 내용 삭제 실패(주기 작업이 다시 시도): uploads=%s",
            ",".join(str(upload_id) for upload_id in upload_ids),
            exc_info=True,
        )


def delete_superseded_contents(
    db: Session,
    now: datetime,
    *,
    upload_ids: Sequence[uuid.UUID] | None = None,
    actor_id: uuid.UUID | None = None,
) -> int:
    """대기 칸·현재 파일이 아닌데 내용이 남은 업로드의 파일 내용을 지운다(멱등). 지운 업로드 수.

    `upload_ids`를 주면 그 업로드만 본다(반영 직후). 없으면 모든 업로드에서 고른다(주기 작업).
    지운 업로드마다 그 업로드의 묶음에 이력 `DELETE_CONTENT`를 남긴다.
    """
    candidates = (
        list(upload_ids) if upload_ids is not None else repository.stale_content_upload_ids(db)
    )
    # 후보 조회 트랜잭션을 끝내고 잠금 조회로 새 트랜잭션을 시작한다(스냅숏 충돌 방지).
    db.rollback()
    if not candidates:
        return 0

    def clear() -> int:
        targets = repository.lock_stale_contents(db, candidates)
        if targets:
            repository.clear_contents(db, [target.upload_id for target in targets], now)
            for target in targets:
                repository.add_history(
                    db,
                    target.batch_id,
                    BatchAction.DELETE_CONTENT,
                    now,
                    actor_id=actor_id,
                    upload_id=target.upload_id,
                )
        db.commit()
        return len(targets)

    return retry_on_conflict(db, clear, label="이전 업로드 파일 내용 삭제")


def cleanup_contents_job() -> None:
    """`app.jobs`가 `exclusive_job`으로 등록하는 주기 작업."""
    with get_sessionmaker()() as db:
        count = delete_superseded_contents(db, now_kst())
    logger.info("이전 업로드 파일 내용 삭제: %d건", count)
