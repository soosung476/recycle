"""구역·담당 구역 저장소.

구역 이름은 raw_bins에서 zone_id별 첫 이름(MIN)을 쓴다(원본이 같은 zone_id에 다른 이름을 줘도 구역은
zone_id 하나에 한 줄).
"""

import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.raw_data.models import RawBin
from app.zones.models import MemberZone


@dataclass(frozen=True)
class ZoneRow:
    zone_id: str
    zone_name: str
    bin_count: int


def list_zones(db: Session, zone_ids: Iterable[str] | None = None) -> list[ZoneRow]:
    """구역 목록(zone_id 오름차순). `zone_ids`를 주면 그 구역만."""
    query = (
        select(RawBin.zone_id, func.min(RawBin.zone_name), func.count())
        .group_by(RawBin.zone_id)
        .order_by(RawBin.zone_id)
    )
    if zone_ids is not None:
        wanted = set(zone_ids)
        if not wanted:
            return []
        query = query.where(RawBin.zone_id.in_(wanted))
    return [ZoneRow(*row) for row in db.execute(query).all()]


def existing_zone_ids(db: Session, zone_ids: Iterable[str]) -> set[str]:
    wanted = set(zone_ids)
    if not wanted:
        return set()
    query = select(RawBin.zone_id).where(RawBin.zone_id.in_(wanted)).distinct()
    return set(db.scalars(query))


@dataclass(frozen=True)
class BinRow:
    """raw_bins의 수거함 1개(기준 정보)."""

    bin_id: str
    bin_name: str
    zone_id: str
    zone_name: str
    threshold_pct: Decimal


def find_bin(db: Session, bin_id: str) -> BinRow | None:
    """bin_id가 정확히 같은(대소문자 구분) 수거함. 없으면 None."""
    query = select(
        RawBin.bin_id, RawBin.bin_name, RawBin.zone_id, RawBin.zone_name, RawBin.threshold_pct
    ).where(RawBin.bin_id == bin_id)
    row = db.execute(query).first()
    return None if row is None else BinRow(*row)


def member_zone_rows(db: Session, member_id: uuid.UUID) -> list[MemberZone]:
    """해제한 행(소프트 삭제)까지 모두 돌려준다(다시 배정하면 그 행을 되살림)."""
    query = (
        select(MemberZone)
        .where(MemberZone.member_id == member_id)
        .execution_options(populate_existing=True)
    )
    return list(db.scalars(query))


def active_zone_ids(db: Session, member_id: uuid.UUID) -> set[str]:
    query = select(MemberZone.zone_id).where(
        MemberZone.member_id == member_id, MemberZone.deleted_at.is_(None)
    )
    return set(db.scalars(query))


def add_member_zone(db: Session, member_zone: MemberZone) -> None:
    db.add(member_zone)
