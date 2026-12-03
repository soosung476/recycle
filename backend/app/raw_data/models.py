"""원본 CSV 적재 테이블(명세 7.3절 '로컬 DB 테이블과 원본 조회 필터', E8).

- `raw_load_files`: 적재한 파일 1건(종류·원래 파일명·내용 SHA-256·건수·적재 시각·상태).
- `raw_bins`(master), `raw_bin_measurements`(측정), `raw_bin_collections`(수거): CSV 헤더 열 +
  출처(입력 파일 기록 ID `load_file_id`, 입력 행 번호 `source_row`, 적재 시각 `loaded_at`).
  업무 키(`bin_id`·`measurement_id`·`collection_id`)는 고유다. 원본 행은 지우지 않는다.
- `raw_load_issues`: 적재하지 않았거나(INVALID·UNKNOWN_BIN·CONFLICT) 한 번만 쓴(DUPLICATE) 행.
- 이력의 `bin_id`는 `raw_bins.bin_id`(업무 키)를 참조한다(외래 키). 정상 이력은 기준에 있는
  수거함만 들어간다.
- ID·코드·분류 열(`bin_id`·`zone_id`·`bin_type`·`measurement_id`·`collection_id`)은 이진
  콜레이션(`utf8mb4_bin`)이다. 테이블 기본 콜레이션은 대소문자를 무시하므로, 업무 키의 고유 제약과
  정확히 일치 조건이 `B001`과 `b001`을 같게 보지 않도록 열에서 바꾼다.
- 행 번호는 헤더를 1행으로 센 CSV 줄 번호다(따옴표 안 줄바꿈이 있으면 그 행이 시작한 줄).
"""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import CHAR, ForeignKey, Index, Integer, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.core.orm import Base, KSTDateTimeColumn, UUIDBinary, UUIDPrimaryKeyMixin, table_args
from app.raw_data.constants import (
    EXACT_COLLATION,
    FILE_NAME_MAX,
    ID_MAX,
    NAME_MAX,
    PCT_PRECISION,
    PCT_SCALE,
    TYPE_MAX,
    RawKind,
)


def _exact(length: int) -> String:
    return String(length, collation=EXACT_COLLATION)


def _pct() -> Numeric[Decimal]:
    return Numeric(PCT_PRECISION, PCT_SCALE, asdecimal=True)


class RawLoadFile(UUIDPrimaryKeyMixin, Base):
    """적재한 원본 파일 1건. 같은 종류·같은 내용(SHA-256)의 파일은 다시 적재하지 않는다."""

    __tablename__ = "raw_load_files"
    __table_args__ = table_args(Index(None, "kind", "loaded_at"))

    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    file_name: Mapped[str] = mapped_column(String(FILE_NAME_MAX), nullable=False)
    content_sha256: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    total_rows: Mapped[int] = mapped_column(Integer, nullable=False)
    inserted_rows: Mapped[int] = mapped_column(Integer, nullable=False)
    duplicate_rows: Mapped[int] = mapped_column(Integer, nullable=False)
    conflict_rows: Mapped[int] = mapped_column(Integer, nullable=False)
    error_rows: Mapped[int] = mapped_column(Integer, nullable=False)
    loaded_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False)


class _Provenance:
    """원본 행의 출처: 입력 파일 기록 ID, 입력 행 번호, 적재 시각."""

    load_file_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("raw_load_files.id"), nullable=False, index=True
    )
    source_row: Mapped[int] = mapped_column(Integer, nullable=False)
    loaded_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)


class RawBin(UUIDPrimaryKeyMixin, _Provenance, Base):
    """master.csv 1행 = 수거함 1개."""

    __tablename__ = "raw_bins"
    # master는 업무 날짜가 없어 적재 시각으로 거른다(명세 7.3절)
    __table_args__ = table_args(Index(None, "zone_id"), Index(None, "loaded_at"))

    bin_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False, unique=True)
    bin_name: Mapped[str] = mapped_column(String(NAME_MAX), nullable=False)
    zone_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False)
    zone_name: Mapped[str] = mapped_column(String(NAME_MAX), nullable=False)
    bin_type: Mapped[str] = mapped_column(_exact(TYPE_MAX), nullable=False)
    threshold_pct: Mapped[Decimal] = mapped_column(_pct(), nullable=False)


class RawBinMeasurement(UUIDPrimaryKeyMixin, _Provenance, Base):
    """measurements.csv(갱신 파일 포함) 1행 = 적재율 측정 1건."""

    __tablename__ = "raw_bin_measurements"
    # E8: (측정 시각), (수거함 ID, 측정 시각). 뒤 인덱스가 bin_id 외래 키의 인덱스를 겸한다.
    __table_args__ = table_args(
        Index(None, "measured_at"),
        Index(None, "bin_id", "measured_at"),
    )

    measurement_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False, unique=True)
    bin_id: Mapped[str] = mapped_column(
        _exact(ID_MAX), ForeignKey("raw_bins.bin_id"), nullable=False
    )
    measured_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    fill_pct: Mapped[Decimal] = mapped_column(_pct(), nullable=False)


class RawBinCollection(UUIDPrimaryKeyMixin, _Provenance, Base):
    """collections.csv(갱신 파일 포함) 1행 = 완료된 수거 작업 1건."""

    __tablename__ = "raw_bin_collections"
    __table_args__ = table_args(
        Index(None, "collected_at"),
        Index(None, "bin_id", "collected_at"),
    )

    collection_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False, unique=True)
    bin_id: Mapped[str] = mapped_column(
        _exact(ID_MAX), ForeignKey("raw_bins.bin_id"), nullable=False
    )
    collected_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)


class RawLoadIssue(UUIDPrimaryKeyMixin, Base):
    """적재 문제 행 1건(입력 행마다 하나: 여러 열이 틀리면 첫 번째 열)."""

    __tablename__ = "raw_load_issues"

    load_file_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("raw_load_files.id"), nullable=False, index=True
    )
    source_row: Mapped[int] = mapped_column(Integer, nullable=False)
    issue_type: Mapped[str] = mapped_column(String(20), nullable=False)
    # 열 개수가 헤더와 다른 행은 열 이름이 없다(NULL)
    column_name: Mapped[str | None] = mapped_column(String(50), nullable=True)
    reason: Mapped[str] = mapped_column(String(255), nullable=False)
    # 그 열의 원래 값(열 개수 오류는 행 전체를 쉼표로 이은 값)
    raw_value: Mapped[str | None] = mapped_column(Text, nullable=True)


RawRowModel = type[RawBin] | type[RawBinMeasurement] | type[RawBinCollection]
# 파일 종류 -> 원본 테이블 모델
RAW_MODELS: dict[RawKind, RawRowModel] = {
    RawKind.MASTER: RawBin,
    RawKind.MEASUREMENTS: RawBinMeasurement,
    RawKind.COLLECTIONS: RawBinCollection,
}
