"""메뉴·역할 권한·위임·권한 이력 테이블(명세 5절·7.2절, E4).

- `menu`: 2단계 메뉴(K8). 키·경로·상위·영역·사용 가능한 기능·고정 여부는 코드(카탈로그)가 정하고
  시드가 맞춘다. 관리자는 이름·순서·활성 여부만 바꾼다.
- `role_menu_access`·`role_menu_action`: 역할 단위 메뉴 접근권·기능 실행권(K1). 회수하면 행을
  지우지 않고 `granted`를 끈다(시드를 다시 실행해도 회수한 권한이 되살아나지 않게). 메뉴 접근을
  회수해도 기능 실행권 행은 그대로 두며, 접근 없이는 실행권이 있어도 통과하지 않는다.
- `delegation`: 위임 범위(K2·K3). 위임받는 역할, 관리 대상 하위 역할, 메뉴, 범위(메뉴 접근
  `access` 또는 기능 하나), 유효 여부, 변경자·변경 시각.
- `permission_history`: 권한 부여·회수, 메뉴 설정 변경, 위임 변경의 이력(E4).

같은 역할·메뉴(·기능)와 같은 위임은 고유 제약으로 한 행만 둔다.
"""

import uuid
from datetime import datetime

from sqlalchemy import Boolean, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.kst import now_kst
from app.core.orm import (
    Base,
    KSTDateTimeColumn,
    TimestampMixin,
    UUIDBinary,
    UUIDPrimaryKeyMixin,
    table_args,
)
from app.permissions.catalog import Action

ACTIONS_SEPARATOR = ","


class Menu(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "menu"

    key: Mapped[str] = mapped_column(String(50), nullable=False, unique=True)
    name: Mapped[str] = mapped_column(String(50), nullable=False)
    # 화면 경로. 상위 메뉴는 NULL
    path: Mapped[str | None] = mapped_column(String(100), nullable=True)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("menu.id"), nullable=True, index=True
    )
    # `USER`·`ADMIN`
    area: Mapped[str] = mapped_column(String(10), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # 사용 가능한 기능(소문자, 쉼표로 이음, 없으면 빈 문자열)
    available_actions: Mapped[str] = mapped_column(String(100), nullable=False, default="")
    is_fixed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    @property
    def actions(self) -> tuple[Action, ...]:
        return parse_actions(self.available_actions)

    @property
    def is_parent(self) -> bool:
        return self.parent_id is None


def parse_actions(value: str) -> tuple[Action, ...]:
    return tuple(Action(item) for item in value.split(ACTIONS_SEPARATOR) if item)


def join_actions(actions: tuple[Action, ...]) -> str:
    return ACTIONS_SEPARATOR.join(action.value for action in actions)


class RoleMenuAccess(UUIDPrimaryKeyMixin, Base):
    """역할-메뉴 접근권."""

    __tablename__ = "role_menu_access"
    __table_args__ = table_args(UniqueConstraint("role_id", "menu_id"))

    role_id: Mapped[uuid.UUID] = mapped_column(UUIDBinary(), ForeignKey("role.id"), nullable=False)
    menu_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("menu.id"), nullable=False, index=True
    )
    granted: Mapped[bool] = mapped_column(Boolean, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        KSTDateTimeColumn(), nullable=False, default=now_kst
    )


class RoleMenuAction(UUIDPrimaryKeyMixin, Base):
    """역할-메뉴-기능 실행권."""

    __tablename__ = "role_menu_action"
    __table_args__ = table_args(UniqueConstraint("role_id", "menu_id", "action"))

    role_id: Mapped[uuid.UUID] = mapped_column(UUIDBinary(), ForeignKey("role.id"), nullable=False)
    menu_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("menu.id"), nullable=False, index=True
    )
    action: Mapped[str] = mapped_column(String(20), nullable=False)
    granted: Mapped[bool] = mapped_column(Boolean, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        KSTDateTimeColumn(), nullable=False, default=now_kst
    )


class Delegation(UUIDPrimaryKeyMixin, Base):
    """위임 범위. 위임받는 역할이 관리 대상 하위 역할의 메뉴 접근(`access`) 또는 기능 하나를
    바꿀 수 있다(유효할 때만)."""

    __tablename__ = "delegation"
    __table_args__ = table_args(
        UniqueConstraint("grantee_role_id", "target_role_id", "menu_id", "scope")
    )

    grantee_role_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("role.id"), nullable=False
    )
    target_role_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("role.id"), nullable=False, index=True
    )
    menu_id: Mapped[uuid.UUID] = mapped_column(
        UUIDBinary(), ForeignKey("menu.id"), nullable=False, index=True
    )
    # `access` 또는 기능 이름(소문자)
    scope: Mapped[str] = mapped_column(String(20), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    # 마지막 변경자(시드처럼 작업자 계정이 없으면 NULL)와 변경 시각
    changed_by_member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    changed_at: Mapped[datetime] = mapped_column(
        KSTDateTimeColumn(), nullable=False, default=now_kst
    )


class PermissionHistory(UUIDPrimaryKeyMixin, Base):
    """권한 이력(E4). 종류: 권한 부여·회수 / 메뉴 설정 변경 / 위임 변경.

    - 권한: `role_id`(권한이 바뀐 역할)·`menu_id`·`scope`·`granted`(부여 true, 회수 false)
    - 메뉴 설정: `menu_id`와 바뀐 항목의 전후 값(`before_value`·`after_value`, JSON 문자열)
    - 위임: `role_id`(위임받는 역할)·`target_role_id`(관리 대상 역할)·`menu_id`·`scope`·`granted`
      (위임 유효 true, 무효 false)
    """

    __tablename__ = "permission_history"

    kind: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    actor_member_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("member.id"), nullable=True, index=True
    )
    changed_at: Mapped[datetime] = mapped_column(KSTDateTimeColumn(), nullable=False, index=True)
    role_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("role.id"), nullable=True, index=True
    )
    target_role_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("role.id"), nullable=True, index=True
    )
    menu_id: Mapped[uuid.UUID | None] = mapped_column(
        UUIDBinary(), ForeignKey("menu.id"), nullable=True, index=True
    )
    scope: Mapped[str | None] = mapped_column(String(20), nullable=True)
    granted: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    before_value: Mapped[str | None] = mapped_column(String(500), nullable=True)
    after_value: Mapped[str | None] = mapped_column(String(500), nullable=True)
