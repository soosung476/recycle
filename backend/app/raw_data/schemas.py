"""별도 데이터 관리 API 요청·응답 스키마(F4: 프런트엔드가 `openapi.json`에서 타입 생성).

필터 규칙(명세 7.3절 '로컬 DB 테이블과 원본 조회 필터')
- ID·코드·분류(`bin_id`·`zone_id`·`bin_type`·`measurement_id`·`collection_id`)는 정확히 일치
  (대소문자 구분). 이름(`bin_name`·`zone_name`)은 부분 일치(대소문자 무시, `%`·`_`는 글자 그대로).
  문자열 조건은 앞뒤 공백을 지우고, 빈 값은 조건 없음이다.
- 수치(`threshold_*`·`fill_*`)는 최소·최대를 포함하는 범위. 최소 > 최대면 400
  `INVALID_NUMBER_RANGE`(field: 최대 쪽). 같으면 그 값만.
- 시각은 KST `YYYY-MM-DD HH:mm:ss`(아니면 400 `INVALID_DATETIME`)이고 `시작 <= 값 < 종료`.
  시작 >= 종료면 400 `INVALID_RANGE`(field: 종료 쪽). 한쪽만 주면 그쪽만 건다. master는 업무 날짜가
  없어 적재 시각(`loaded_*`)으로 거른다.
- 모든 조건은 함께 적용한다(AND). 알 수 없는 필드는 400이다.
"""

import uuid
from typing import Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import KSTDateTime, check_range
from app.core.pagination import PageRequest
from app.raw_data.constants import ID_MAX, NAME_MAX, TYPE_MAX, RawKind

# ---- 파일 목록 ----


class RawDataLoadItem(BaseModel):
    """적재 기록 1건(파일 1개를 한 번 적재한 결과)."""

    id: uuid.UUID
    file_name: str = Field(description="원래 파일명", examples=["measurements.csv"])
    loaded_at: KSTDateTime = Field(description="적재 시각")
    total_rows: int = Field(description="파일의 데이터 행 수(헤더·빈 줄 제외)")
    inserted: int = Field(description="적재한 행 수")
    duplicates: int = Field(description="같은 ID·같은 값이라 건너뛴 행 수(DUPLICATE)")
    conflicts: int = Field(description="같은 ID·다른 값이라 기존 행을 유지한 행 수(CONFLICT)")
    errors: int = Field(description="형식 오류(INVALID)·기준에 없는 수거함(UNKNOWN_BIN) 행 수")


class RawDataFile(BaseModel):
    """원본 파일 종류 1개(파일 탭 하나)."""

    kind: RawKind
    table: str = Field(description="로컬 DB 테이블", examples=["raw_bin_measurements"])
    headers: list[str] = Field(description="CSV 헤더(명세 2절 순서)")
    row_count: int = Field(description="테이블의 원본 행 수")
    last_loaded_at: KSTDateTime | None = Field(description="마지막 적재 시각(적재 전이면 null)")
    loads: list[RawDataLoadItem] = Field(description="적재 기록(최신순)")


class RawDataFilesResponse(BaseModel):
    files: list[RawDataFile] = Field(description="master·measurements·collections 순")


# ---- 검색 요청 ----


def _strip_or_none(value: str | None) -> str | None:
    if value is None:
        return None
    return value.strip() or None


def _check_number_range(minimum: float | None, maximum: float | None, *, field: str) -> None:
    if minimum is not None and maximum is not None and minimum > maximum:
        raise BadRequestError(code=ErrorCode.INVALID_NUMBER_RANGE, field=field)


def _check_period(start: KSTDateTime | None, end: KSTDateTime | None, *, field: str) -> None:
    if start is not None and end is not None:
        check_range(start, end, field=field)


_EXACT = "정확히 일치(대소문자 구분)"
_PARTIAL = "부분 일치(대소문자 무시)"


class _SearchRequest(PageRequest):
    model_config = ConfigDict(extra="forbid")


class RawBinSearchRequest(_SearchRequest):
    """master(raw_bins) 검색. bin_id 오름차순."""

    loaded_from: KSTDateTime | None = Field(default=None, description="적재 시각 시작(포함)")
    loaded_to: KSTDateTime | None = Field(default=None, description="적재 시각 종료(제외)")
    bin_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)
    bin_name: str | None = Field(default=None, max_length=NAME_MAX, description=_PARTIAL)
    zone_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)
    zone_name: str | None = Field(default=None, max_length=NAME_MAX, description=_PARTIAL)
    bin_type: str | None = Field(default=None, max_length=TYPE_MAX, description=_EXACT)
    threshold_min: float | None = Field(
        default=None, allow_inf_nan=False, description="경보 기준 최소(포함)"
    )
    threshold_max: float | None = Field(
        default=None, allow_inf_nan=False, description="경보 기준 최대(포함)"
    )

    @field_validator("bin_id", "bin_name", "zone_id", "zone_name", "bin_type")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return _strip_or_none(value)

    @model_validator(mode="after")
    def _check_ranges(self) -> Self:
        _check_period(self.loaded_from, self.loaded_to, field="loaded_to")
        _check_number_range(self.threshold_min, self.threshold_max, field="threshold_max")
        return self


class RawMeasurementSearchRequest(_SearchRequest):
    """측정(raw_bin_measurements) 검색. 측정 시각 내림차순, 같으면 measurement_id 오름차순."""

    measured_from: KSTDateTime | None = Field(default=None, description="측정 시각 시작(포함)")
    measured_to: KSTDateTime | None = Field(default=None, description="측정 시각 종료(제외)")
    measurement_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)
    bin_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)
    fill_min: float | None = Field(
        default=None, allow_inf_nan=False, description="적재율 최소(포함)"
    )
    fill_max: float | None = Field(
        default=None, allow_inf_nan=False, description="적재율 최대(포함)"
    )

    @field_validator("measurement_id", "bin_id")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return _strip_or_none(value)

    @model_validator(mode="after")
    def _check_ranges(self) -> Self:
        _check_period(self.measured_from, self.measured_to, field="measured_to")
        _check_number_range(self.fill_min, self.fill_max, field="fill_max")
        return self


class RawCollectionSearchRequest(_SearchRequest):
    """수거(raw_bin_collections) 검색. 수거 시각 내림차순, 같으면 collection_id 오름차순."""

    collected_from: KSTDateTime | None = Field(default=None, description="수거 시각 시작(포함)")
    collected_to: KSTDateTime | None = Field(default=None, description="수거 시각 종료(제외)")
    collection_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)
    bin_id: str | None = Field(default=None, max_length=ID_MAX, description=_EXACT)

    @field_validator("collection_id", "bin_id")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        return _strip_or_none(value)

    @model_validator(mode="after")
    def _check_ranges(self) -> Self:
        _check_period(self.collected_from, self.collected_to, field="collected_to")
        return self


# ---- 검색 결과 항목: CSV 헤더 열 + 출처(파일명·입력 행 번호·적재 시각) ----

_FILE_NAME = "출처: 입력 파일명"
_SOURCE_ROW = "출처: 입력 행 번호(헤더가 1행인 CSV 줄 번호)"
_LOADED_AT = "출처: 적재 시각"


class RawBinItem(BaseModel):
    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    bin_type: str
    threshold_pct: float
    file_name: str = Field(description=_FILE_NAME)
    source_row: int = Field(description=_SOURCE_ROW)
    loaded_at: KSTDateTime = Field(description=_LOADED_AT)


class RawMeasurementItem(BaseModel):
    measurement_id: str
    bin_id: str
    measured_at: KSTDateTime
    fill_pct: float
    file_name: str = Field(description=_FILE_NAME)
    source_row: int = Field(description=_SOURCE_ROW)
    loaded_at: KSTDateTime = Field(description=_LOADED_AT)


class RawCollectionItem(BaseModel):
    collection_id: str
    bin_id: str
    collected_at: KSTDateTime
    file_name: str = Field(description=_FILE_NAME)
    source_row: int = Field(description=_SOURCE_ROW)
    loaded_at: KSTDateTime = Field(description=_LOADED_AT)
