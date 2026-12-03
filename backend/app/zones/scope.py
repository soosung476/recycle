"""담당 구역 범위로 반영된 결과를 조회할 때 쓰는 공통 도구(K6, 명세 4절 '데이터 범위').

대시보드(⑦-1)와 수거함 목록·상세(⑦-2)가 함께 쓴다. 범위는 `app.zones.service.get_zone_scope`로
매 요청 DB에서 읽고(K10), 관리자 3역할은 전체, 사용자는 배정된 구역이다.

- `zone_condition(column, scope)`: 결과 행의 zone_id 열을 범위로 거르는 SQL 조건. 전체면 참,
  담당 구역이 없으면 거짓(행 없음).
- `scoped_zones(db, scope)`: 범위 안 구역 목록(raw_bins의 zone_id·zone_name, zone_id 순).
- `require_zone(db, scope, zone_id)`: 조회 조건의 zone_id가 raw_bins에 있고 범위 안인지 확인한다.
  아니면 400 `VALIDATION_ERROR`(field zone_id).
- `require_bin(db, scope, bin_id)`: 수거함이 raw_bins에 있고 그 구역이 범위 안인지 확인하고
  raw_bins의 수거함 정보를 돌려준다. 아니면 400 `VALIDATION_ERROR`(field bin_id).

없는 대상과 범위 밖 대상은 같은 오류·문구다(사용자에게 담당 밖 구역·수거함의 존재를 드러내지 않음).
"""

from sqlalchemy import ColumnElement, false, true
from sqlalchemy.orm import Mapped, Session

from app.core.errors import BadRequestError, ErrorCode
from app.zones import repository
from app.zones.repository import BinRow, ZoneRow
from app.zones.service import ZoneScope

ZONE_FIELD = "zone_id"
BIN_FIELD = "bin_id"
UNKNOWN_ZONE_MESSAGE = "조회할 수 없는 구역입니다."
UNKNOWN_BIN_MESSAGE = "조회할 수 없는 수거함입니다."


def zone_condition(column: Mapped[str], scope: ZoneScope) -> ColumnElement[bool]:
    if scope.all_zones:
        return true()
    if not scope.zone_ids:
        return false()
    return column.in_(sorted(scope.zone_ids))


def scoped_zones(db: Session, scope: ZoneScope) -> list[ZoneRow]:
    return repository.list_zones(db, None if scope.all_zones else scope.zone_ids)


def require_zone(db: Session, scope: ZoneScope, zone_id: str, *, field: str = ZONE_FIELD) -> None:
    if not scope.allows(zone_id) or not repository.existing_zone_ids(db, [zone_id]):
        raise BadRequestError(UNKNOWN_ZONE_MESSAGE, code=ErrorCode.VALIDATION_ERROR, field=field)


def require_bin(db: Session, scope: ZoneScope, bin_id: str, *, field: str = BIN_FIELD) -> BinRow:
    found = repository.find_bin(db, bin_id)
    if found is None or not scope.allows(found.zone_id):
        raise BadRequestError(UNKNOWN_BIN_MESSAGE, code=ErrorCode.VALIDATION_ERROR, field=field)
    return found
