"""결과 업로드·반영·현재 결과 API 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성)."""

import uuid
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any

from fastapi import UploadFile
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator
from starlette.datastructures import UploadFile as StarletteUploadFile

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import KSTDateTime
from app.core.pagination import PageRequest
from app.raw_data.constants import ID_MAX
from app.results.constants import PIN_NAME_MAX, ApplyOutcome, FileFormat, ResultType


class ResultUploadForm(BaseModel):
    """업로드 multipart 본문. 기준 기간은 입력받지 않고 서버가 파일에서 읽는다."""

    file: UploadFile = Field(
        description="결과 파일(.xlsx의 `result` 시트 또는 UTF-8 .csv). 크기·행 수 상한 없음"
    )
    result_type: ResultType = Field(description="결과 종류")
    pin_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=PIN_NAME_MAX)
    ] = Field(description="SYNCBOX 출력 Pin 이름(자유 텍스트, 앞뒤 공백 제거 후 1~100자)")
    batch_id: uuid.UUID | None = Field(
        default=None,
        description="넣을 대기 묶음 ID(본인의 대기 중인 묶음). "
        "없으면 파일의 기간으로 새 묶음을 만든다",
    )

    @field_validator("file", mode="before")
    @classmethod
    def _require_file(cls, value: Any) -> Any:
        if not isinstance(value, StarletteUploadFile):
            raise ValueError("파일을 선택하세요.")
        return value


class ResultBatchState(StrEnum):
    """묶음 상태(API 값)."""

    PENDING = "pending"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    APPLIED = "applied"
    SUPERSEDED = "superseded"


class ResultUploadErrorItem(BaseModel):
    row: int = Field(description="헤더를 1행으로 센 시트·CSV 행 번호")
    field: str | None = Field(description="열 이름(열 개수 오류는 null)")
    reason: str


class ResultUploadView(BaseModel):
    """묶음의 파일 칸 하나(업로드 1건의 검사 결과·미리보기)."""

    upload_id: uuid.UUID = Field(description="서버가 만든 순서 있는 업로드 ID(UUID v7)")
    result_type: ResultType
    pin_name: str
    file_name: str = Field(description="원래 파일명")
    file_format: FileFormat
    uploaded_at: KSTDateTime = Field(description="서버가 파일을 받은 시각")
    exported_at: KSTDateTime | None = Field(
        description="XLSX 문서 속성에서 확인한 내보내기 시각(CSV이거나 없으면 null)"
    )
    row_count: int = Field(description="데이터 행 수(헤더·완전히 빈 행 제외)")
    valid: bool = Field(description="행 오류가 없으면 true")
    error_count: int = Field(description="전체 행 오류 수")
    errors: list[ResultUploadErrorItem] = Field(
        description="행 오류 처음 100건(파일 행 순서). 전체는 오류 행 CSV"
    )
    preview_rows: list[dict[str, str | None]] = Field(
        description="데이터 앞 10행. 키는 헤더, 값은 정규화 문자열"
        "(시각은 KST, 수치는 십진 표기)이고 빈값은 null"
    )
    same_as_active: bool | None = Field(
        description="유효한 업로드이고 그 기간·종류의 현재 업로드가 있으면 정규화 내용이 같은지"
        "(true면 반영할 때 집계 행을 재사용), 아니면 null"
    )


class ResultBatchFiles(BaseModel):
    bin_latest: ResultUploadView | None
    bin_hourly: ResultUploadView | None


class ResultBatchView(BaseModel):
    """묶음 보기(대기·취소·반영·superseded, 만료 시각 전까지)."""

    batch_id: uuid.UUID
    status: ResultBatchState
    period_start: KSTDateTime = Field(description="파일에서 읽은 기준 기간 시작(포함)")
    period_end: KSTDateTime = Field(description="기준 기간 종료(제외)")
    created_at: KSTDateTime
    expires_at: KSTDateTime = Field(description="이 시각이 지나면 묶음을 폐기(생성 + 24시간)")
    ready: bool = Field(description="대기 중이고 두 칸이 모두 차 있고 둘 다 유효함(반영 가능)")
    missing: list[ResultType] = Field(description="비어 있는 칸의 결과 종류")
    files: ResultBatchFiles


class ResultBatchListResponse(BaseModel):
    batches: list[ResultBatchView] = Field(description="본인의 만료 전 대기 묶음(생성 최신순)")


# ---- 반영 ----


class ResultApplyFile(BaseModel):
    result_type: ResultType
    reused: bool = Field(
        description="같은 내용이라 그 기간의 기존 집계 행을 그대로 둠(현재 파일 정보만 바뀜)"
    )


class ResultApplyResponse(BaseModel):
    """반영 결과."""

    outcome: ApplyOutcome = Field(
        description="applied: 하나 이상 새로 저장, already_applied: 두 종류 모두 같은 내용"
        "('이미 반영됨'), superseded: 더 최신 묶음이 이미 반영되어 현재 결과를 바꾸지 않음"
    )
    batch: ResultBatchView
    files: list[ResultApplyFile] = Field(
        description="결과 종류별 재사용 여부(bin_latest·bin_hourly 순). superseded면 빈 목록"
    )


# ---- 현재 결과 ----


class ActiveResultFile(BaseModel):
    """기간의 현재 파일 1개(이전 업로드는 보여 주지 않는다)."""

    result_type: ResultType
    pin_name: str
    file_name: str = Field(description="원래 파일명")
    file_format: FileFormat
    uploaded_at: KSTDateTime = Field(description="서버가 파일을 받은 시각")
    row_count: int = Field(description="데이터 행 수")


class ActiveResultPeriod(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime
    applied_at: KSTDateTime = Field(description="현재 결과로 반영한 시각")
    uploaded_at: KSTDateTime = Field(description="두 현재 파일의 업로드 시각 중 늦은 값")
    files: list[ActiveResultFile] = Field(description="bin_latest·bin_hourly 순")


class ActiveResultsResponse(BaseModel):
    periods: list[ActiveResultPeriod] = Field(description="현재 결과가 있는 기간(시작 최신순)")


# ---- 반영된 집계 행 검색 ----

_EXACT = "정확히 일치(대소문자 구분). 앞뒤 공백을 지우고 빈 값은 조건 없음"


class ResultRowSearchRequest(PageRequest):
    """반영된 집계 행 검색(그 기간의 현재 결과). 알 수 없는 필드는 400."""

    model_config = ConfigDict(extra="forbid")

    period_start: KSTDateTime = Field(
        description="기준 기간 시작(KST, 정시). 기간은 시작 이상 시작 + 12시간 미만"
    )
    zone_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)
    bin_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)

    @field_validator("period_start")
    @classmethod
    def _on_the_hour(cls, value: datetime) -> datetime:
        if value.minute or value.second:
            raise BadRequestError(
                "period_start는 정시(분·초 0)여야 합니다.",
                code=ErrorCode.VALIDATION_ERROR,
                field="period_start",
            )
        return value

    @field_validator("zone_id", "bin_id")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


class BinLatestItem(BaseModel):
    """반영된 최신 상태 1행(결과 헤더 열). 수치는 JSON 수, 미확인 값은 null(0 아님)."""

    period_start: KSTDateTime
    period_end: KSTDateTime
    zone_id: str
    zone_name: str
    bin_id: str
    bin_name: str
    bin_type: str
    measured_at: KSTDateTime | None
    last_collected_at: KSTDateTime | None
    fill_pct: float | None
    threshold_pct: float
    is_over_threshold: int | None = Field(description="1 초과, 0 아님, null 미확인")


class BinHourlyItem(BaseModel):
    """반영된 시간대 집계 1행(결과 헤더 열)."""

    period_start: KSTDateTime
    period_end: KSTDateTime
    zone_id: str
    zone_name: str
    bin_id: str
    bin_name: str
    hour_start: KSTDateTime
    measurement_count: int
    over_count: int
    avg_fill_pct: float
