"""결과 업로드 API 요청·응답 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성)."""

import uuid
from enum import StrEnum
from typing import Annotated, Any

from fastapi import UploadFile
from pydantic import BaseModel, Field, StringConstraints, field_validator
from starlette.datastructures import UploadFile as StarletteUploadFile

from app.core.kst import KSTDateTime
from app.results.constants import PIN_NAME_MAX, FileFormat, ResultType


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


class ResultBatchFiles(BaseModel):
    bin_latest: ResultUploadView | None
    bin_hourly: ResultUploadView | None


class ResultBatchView(BaseModel):
    """대기 묶음 보기."""

    batch_id: uuid.UUID
    status: ResultBatchState
    period_start: KSTDateTime = Field(description="파일에서 읽은 기준 기간 시작(포함)")
    period_end: KSTDateTime = Field(description="기준 기간 종료(제외)")
    created_at: KSTDateTime
    expires_at: KSTDateTime = Field(description="이 시각이 지나면 묶음을 폐기(생성 + 24시간)")
    ready: bool = Field(description="두 칸이 모두 차 있고 둘 다 유효함(반영 가능)")
    missing: list[ResultType] = Field(description="비어 있는 칸의 결과 종류")
    files: ResultBatchFiles


class ResultBatchListResponse(BaseModel):
    batches: list[ResultBatchView] = Field(description="본인의 만료 전 대기 묶음(생성 최신순)")
