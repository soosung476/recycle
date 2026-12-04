"""구역·담당 구역 서비스(K6, 명세 7.2절 '데이터 범위').

- 구역 목록: raw_bins의 (zone_id, zone_name)과 수거함 수(zone_id 순).
- 담당 구역 범위(공개 API, 스토리 ⑦이 사용자 조회 API에 붙임): `get_zone_scope(db, member)`
  관리자 3역할은 전체(`ZoneScope.all_zones`), 사용자는 배정된 zone_id 집합(없으면 빈 집합 ->
  '담당 구역이 없습니다'). 예:

      scope = get_zone_scope(db, member)
      if not scope.all_zones:
          query = query.where(Model.zone_id.in_(scope.zone_ids))  # 빈 집합이면 결과 없음

- 배정 변경(`replace_member_zones`)은 관리자 회원 관리 서비스가 대상 회원 행을 잠근 트랜잭션에서
  부른다(커밋하지 않음). 해제는 소프트 삭제, 다시 배정하면 같은 행을 되살린다.
- 회원 이력의 바뀐 항목: `zones:+PZ001|+PZ002|-PZ003`(+ 추가, - 해제, zone_id는 퍼센트 인코딩).
"""

import uuid
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import quote, unquote

from sqlalchemy.orm import Session

from app.members.constants import ADMIN_ROLE_CODES
from app.members.models import Member
from app.zones import repository
from app.zones.models import MemberZone
from app.zones.schemas import MemberZoneItem, MemberZonesResponse, ZoneItem, ZoneListResponse

ZONES_FIELD = "zones"
_ADDED, _REMOVED, _SEPARATOR = "+", "-", "|"


# ---- 구역 목록 ----


def list_zones(db: Session) -> ZoneListResponse:
    return ZoneListResponse(
        zones=[
            ZoneItem(zone_id=row.zone_id, zone_name=row.zone_name, bin_count=row.bin_count)
            for row in repository.list_zones(db)
        ]
    )


def member_zones(db: Session, member_id: uuid.UUID) -> MemberZonesResponse:
    """회원의 담당 구역(해제한 것 제외, zone_id 오름차순)."""
    zone_ids = repository.active_zone_ids(db, member_id)
    rows = repository.list_zones(db, zone_ids)
    return MemberZonesResponse(
        zones=[MemberZoneItem(zone_id=row.zone_id, zone_name=row.zone_name) for row in rows]
    )


# ---- 담당 구역 범위 ----


@dataclass(frozen=True)
class ZoneScope:
    """회원이 볼 수 있는 구역. `all_zones`이면 전체, 아니면 `zone_ids`만(빈 집합이면 없음)."""

    all_zones: bool
    zone_ids: frozenset[str] = frozenset()

    def allows(self, zone_id: str) -> bool:
        return self.all_zones or zone_id in self.zone_ids

    @property
    def is_empty(self) -> bool:
        """담당 구역이 없는 사용자('담당 구역이 없습니다' 안내 대상)."""
        return not self.all_zones and not self.zone_ids


ALL_ZONES = ZoneScope(all_zones=True)


def get_zone_scope(db: Session, member: Member) -> ZoneScope:
    """관리자 3역할은 전체, 사용자는 배정된 zone_id 집합. 매 요청 DB에서 읽는다(K10)."""
    if member.role.role_code in ADMIN_ROLE_CODES:
        return ALL_ZONES
    return ZoneScope(all_zones=False, zone_ids=frozenset(repository.active_zone_ids(db, member.id)))


# ---- 배정 변경 ----


@dataclass(frozen=True)
class ZoneChange:
    added: tuple[str, ...]
    removed: tuple[str, ...]

    @property
    def changed(self) -> bool:
        return bool(self.added or self.removed)

    def history_field(self) -> str:
        """회원 이력의 바뀐 항목: `zones:+PZ001|-PZ003`."""
        entries = [f"{_ADDED}{quote(zone_id, safe='')}" for zone_id in self.added]
        entries += [f"{_REMOVED}{quote(zone_id, safe='')}" for zone_id in self.removed]
        return f"{ZONES_FIELD}:{_SEPARATOR.join(entries)}"


def parse_zone_change(change: str) -> ZoneChange:
    """`history_field`의 `zones:` 뒤 값 -> 추가·해제 목록."""
    added: list[str] = []
    removed: list[str] = []
    for entry in change.split(_SEPARATOR):
        if entry.startswith(_ADDED):
            added.append(unquote(entry[1:]))
        elif entry.startswith(_REMOVED):
            removed.append(unquote(entry[1:]))
    return ZoneChange(added=tuple(added), removed=tuple(removed))


def replace_member_zones(
    db: Session,
    *,
    member_id: uuid.UUID,
    zone_ids: list[str],
    actor_member_id: uuid.UUID,
    now: datetime,
) -> ZoneChange:
    """담당 구역을 `zone_ids`로 바꾼다(커밋하지 않음). 바뀐 것이 없으면 아무것도 쓰지 않는다."""
    wanted = set(zone_ids)
    rows = {row.zone_id: row for row in repository.member_zone_rows(db, member_id)}
    active = {zone_id for zone_id, row in rows.items() if row.deleted_at is None}
    added = sorted(wanted - active)
    removed = sorted(active - wanted)
    for zone_id in added:
        row = rows.get(zone_id)
        if row is None:
            repository.add_member_zone(
                db,
                MemberZone(
                    member_id=member_id,
                    zone_id=zone_id,
                    assigned_by_member_id=actor_member_id,
                    assigned_at=now,
                ),
            )
        else:  # 해제했던 구역을 다시 배정
            row.deleted_at = None
            row.assigned_by_member_id = actor_member_id
            row.assigned_at = now
    for zone_id in removed:
        rows[zone_id].soft_delete(now)
    db.flush()
    return ZoneChange(added=tuple(added), removed=tuple(removed))
