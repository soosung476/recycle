"""결과 업로드 테이블(명세 7.3절 '재활용 결과 파일 두 개의 대기·반영 상태', D6·E1·E4).

- `result_batches`: 관리자별 대기 묶음 1개(기간·상태·생성/만료/종료 시각·생성 IP의 HMAC 해시).
  IP 평문은 저장하지 않는다(요청 횟수 제한은 해시로 센다).
- `result_uploads`: 파일 업로드 1건. ID는 UUID v7(서버가 만든 순서 있는 업로드 ID)이다. 파일
  내용(LONGBLOB)은 교체·취소·만료되면 NULL로 지우고 `content_deleted_at`을 남긴다(기록은 유지).
  `preview_json`은 업로드 때 정규화한 데이터 앞 10행(JSON)이라 내용을 지운 뒤에도 보인다.
  `normalized_sha256`은 유효한 업로드의 정규화 내용 지문(행 순서·파일명·형식과 무관)이다.
- `result_upload_errors`: 행 오류 1건(파일 행 순서 = `seq`). 오류가 있어도 업로드는 저장한다.
- `result_batch_history`: 묶음 생성·파일 추가·교체·취소·만료·반영·재사용·superseded·내용 삭제
  이력(주기 작업은 작업자 NULL).

반영된 결과(스토리 ⑥-2, 명세 7.3절 '학생이 구현할 Excel 반영 프로세스', 6절 E5·E6):
- `result_active_periods`: 기준 기간별 현재 결과 1행(period_start 고유). 현재 묶음, 결과 종류별 현재
  업로드, 묶음 순서 키(묶음의 두 업로드 중 늦은 쪽의 (서버 업로드 시각, 업로드 ID)), 반영 시각·
  반영자. 같은 기간 반영은 이 행을 `FOR UPDATE`로 잠가 직렬화한다.
- `result_bin_latest`·`result_bin_hourly`: 반영된 집계 행(결과 헤더 열 + 행을 만든 업로드 ID).
  기간마다 현재 결과의 행만 있고(반영할 때 그 기간·종류의 행을 지우고 새로 씀, 같은 내용이면 그대로
  둠), 지난 기간의 집계는 모두 보관한다(E5). 미확인 값은 NULL이다(0으로 바꾸지 않음). 다음
  스토리(대시보드·수거함 목록·상세)는 이 세 테이블만 읽는다.
- ID·코드·분류 열(`zone_id`·`bin_id`·`bin_type`)은 원본(raw_bins)처럼 이진 콜레이션이라 고유 제약과
  정확히 일치 조건이 대소문자를 구분한다. 백분율은 업로드 검사(소수 넷째 자리까지, 0~100)를 그대로
  담는 DECIMAL(7,4)이다.

상태 열은 문자열이다(`app.results.constants`). 묶음의 칸은 종류별로 `REPLACED`가 아닌 업로드
하나이고, 칸을 바꾸는 쓰기는 묶음 행을 잠근(`FOR UPDATE`) 트랜잭션에서만 한다.
"""

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    CHAR,
    Boolean,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.mysql import LONGBLOB, MEDIUMTEXT
from sqlalchemy.orm import Mapped, mapped_column

from app.core.orm import Base, KSTDateTimeColumn, UUIDBinary, UUIDPrimaryKeyMixin, table_args
from app.raw_data.constants import EXACT_COLLATION, ID_MAX, NAME_MAX, TYPE_MAX
from app.results.constants import (
    COLUMN_NAME_MAX,
    FILE_NAME_MAX,
    HISTORY_DETAIL_MAX,
    PIN_NAME_MAX,
    REASON_MAX,
    RESULT_PCT_PRECISION,
    RESULT_PCT_SCALE,
)


class ResultBatch(UUIDPrimaryKeyMixin, Base):
    """관리자별 업로드 묶음. 같은 기간의 bin_latest·bin_hourly 칸을 하나씩 둔다."""

    __tablename__ = "result_batches"
    __table_args__ = table_args(
        # 본인 대기 묶음 목록(소유자 외래 키 인덱스를 겸함)
        Index(None, "owner_member_id", "status", "created_at"),
        # 만료 작업
        Index(None, "status", "expires_at"),
        # 요청 횟수 제한(같은 IP의 최근 묶음)
        Index(None, "created_ip_hash", "created_at"),
    )

    owner_member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False
    )
    period_start: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    period_end: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    created_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    # 생성 요청 IP의 HMAC-SHA256(16진). 요청에 IP가 없으면 NULL
    created_ip_hash: Mapped[str | None] = mapped_column(CHAR(64), nullable=True)
    # 취소·만료(다음 스토리: 반영)로 묶음이 끝난 시각
    closed_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)


class ResultUpload(UUIDPrimaryKeyMixin, Base):
    """결과 파일 업로드 1건(검사 결과·미리보기 포함)."""

    __tablename__ = "result_uploads"
    __table_args__ = table_args(
        # 묶음의 칸(외래 키 인덱스를 겸함)
        Index(None, "batch_id", "result_type", "status"),
    )

    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_batches.id"), nullable=False
    )
    result_type: Mapped[str] = mapped_column(String(20), nullable=False)
    pin_name: Mapped[str] = mapped_column(String(PIN_NAME_MAX), nullable=False)
    file_name: Mapped[str] = mapped_column(String(FILE_NAME_MAX), nullable=False)
    file_format: Mapped[str] = mapped_column(String(10), nullable=False)
    # 파일 원본(D6). 묶음 조회 때 읽지 않도록 지연 로드한다.
    content: Mapped[bytes | None] = mapped_column(LONGBLOB(), nullable=True, deferred=True)
    content_sha256: Mapped[str] = mapped_column(CHAR(64), nullable=False)
    # 정규화 내용 지문(R-6). 유효한 업로드에만 있다.
    normalized_sha256: Mapped[str | None] = mapped_column(CHAR(64), nullable=True)
    uploaded_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    uploaded_by_member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False, index=True
    )
    # XLSX 문서 속성의 수정(없으면 작성) 시각을 KST로. 확인할 수 없으면 NULL
    exported_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)
    period_start: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    period_end: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    row_count: Mapped[int] = mapped_column(Integer, nullable=False)
    error_count: Mapped[int] = mapped_column(Integer, nullable=False)
    is_valid: Mapped[bool] = mapped_column(Boolean, nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False)
    content_deleted_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)
    # 데이터 앞 10행의 정규화 값(JSON 배열: [{헤더: 문자열|null}])
    preview_json: Mapped[str] = mapped_column(MEDIUMTEXT(), nullable=False)


class ResultUploadError(UUIDPrimaryKeyMixin, Base):
    """행 오류 1건. 한 행에 여러 열 오류가 있으면 열마다 1건이다."""

    __tablename__ = "result_upload_errors"
    __table_args__ = table_args(UniqueConstraint("upload_id", "seq"))

    upload_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_uploads.id"), nullable=False
    )
    # 파일 행 순서(0부터)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)
    # 헤더를 1행으로 센 시트·CSV 행 번호
    source_row: Mapped[int] = mapped_column(Integer, nullable=False)
    # 열 개수 오류는 열 이름이 없다(NULL)
    column_name: Mapped[str | None] = mapped_column(String(COLUMN_NAME_MAX), nullable=True)
    reason: Mapped[str] = mapped_column(String(REASON_MAX), nullable=False)
    # 그 칸의 원래 값(2,000자에서 자름). 빈 칸은 NULL
    raw_value: Mapped[str | None] = mapped_column(Text, nullable=True)


class ResultBatchHistory(UUIDPrimaryKeyMixin, Base):
    """묶음 이력(E4)."""

    __tablename__ = "result_batch_history"

    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_batches.id"), nullable=False, index=True
    )
    # 파일 추가·교체 이력의 새 업로드
    upload_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("result_uploads.id"), nullable=True, index=True
    )
    # 작업자. 주기 작업(만료)은 NULL
    actor_member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    action: Mapped[str] = mapped_column(String(20), nullable=False)
    detail: Mapped[str | None] = mapped_column(String(HISTORY_DETAIL_MAX), nullable=True)
    created_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, index=True)


# ---- 반영된 결과(스토리 ⑥-2) ----


def _exact(length: int) -> String:
    return String(length, collation=EXACT_COLLATION)


def _pct() -> Numeric[Decimal]:
    return Numeric(RESULT_PCT_PRECISION, RESULT_PCT_SCALE, asdecimal=True)


class ResultActivePeriod(UUIDPrimaryKeyMixin, Base):
    """기준 기간별 현재 결과(현재 묶음·결과 종류별 현재 업로드·묶음 순서 키)."""

    __tablename__ = "result_active_periods"

    period_start: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, unique=True)
    period_end: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    batch_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_batches.id"), nullable=False, index=True
    )
    bin_latest_upload_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_uploads.id"), nullable=False, index=True
    )
    bin_hourly_upload_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_uploads.id"), nullable=False, index=True
    )
    # 묶음 순서 키: 묶음의 두 업로드 중 늦은 쪽의 (서버 업로드 시각, 업로드 ID)
    order_uploaded_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    order_upload_id: Mapped[uuid.UUID] = mapped_column(UUIDBinary(), nullable=False)
    applied_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    applied_by_member_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=False, index=True
    )


class ResultBinLatest(UUIDPrimaryKeyMixin, Base):
    """반영된 최신 상태 1행 = 기간의 수거함 1개(결과 키: 기간 + bin_id)."""

    __tablename__ = "result_bin_latest"
    __table_args__ = table_args(
        UniqueConstraint("period_start", "bin_id"),
        # 기간·구역별 조회
        Index(None, "period_start", "zone_id"),
    )

    period_start: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    period_end: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    zone_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False)
    zone_name: Mapped[str] = mapped_column(String(NAME_MAX), nullable=False)
    bin_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False)
    bin_name: Mapped[str] = mapped_column(String(NAME_MAX), nullable=False)
    bin_type: Mapped[str] = mapped_column(_exact(TYPE_MAX), nullable=False)
    # 미확인 수거함은 measured_at·fill_pct·is_over_threshold가 모두 NULL(0으로 바꾸지 않음)
    measured_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)
    last_collected_at: Mapped[datetime | None] = mapped_column(KSTDateTimeColumn(), nullable=True)
    fill_pct: Mapped[Decimal | None] = mapped_column(_pct(), nullable=True)
    threshold_pct: Mapped[Decimal] = mapped_column(_pct(), nullable=False)
    # 0 또는 1
    is_over_threshold: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    # 이 행을 만든 업로드(같은 내용으로 재사용하면 현재 업로드보다 이전 업로드일 수 있다)
    upload_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_uploads.id"), nullable=False, index=True
    )


class ResultBinHourly(UUIDPrimaryKeyMixin, Base):
    """반영된 시간대 집계 1행(결과 키: 기간 + bin_id + hour_start)."""

    __tablename__ = "result_bin_hourly"
    __table_args__ = table_args(
        UniqueConstraint("period_start", "bin_id", "hour_start"),
        # 기간·구역별 조회
        Index(None, "period_start", "zone_id"),
    )

    period_start: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    period_end: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    zone_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False)
    zone_name: Mapped[str] = mapped_column(String(NAME_MAX), nullable=False)
    bin_id: Mapped[str] = mapped_column(_exact(ID_MAX), nullable=False)
    bin_name: Mapped[str] = mapped_column(String(NAME_MAX), nullable=False)
    hour_start: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False)
    measurement_count: Mapped[int] = mapped_column(Integer, nullable=False)
    over_count: Mapped[int] = mapped_column(Integer, nullable=False)
    avg_fill_pct: Mapped[Decimal] = mapped_column(_pct(), nullable=False)
    upload_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("result_uploads.id"), nullable=False, index=True
    )
