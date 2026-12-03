"""권한 의존성(공개 API).

- `require_permission(menu_key, action)`: 로그인(`CurrentMember`) 위에서 메뉴 접근권과 기능
  실행권을 매 요청 DB에서 확인한다(K10, 캐시 없음). 메뉴와 상위 메뉴가 모두 활성이고, 회원 역할에
  메뉴 접근권과 그 기능 실행권이 있어야 통과하고, 아니면 403 `FORBIDDEN`이다. 미인증·만료는 인증
  의존성 그대로 401이다. `action`을 빼면(`require_menu_access`) 메뉴 접근만 확인한다. 통과하면 현재
  회원을 돌려준다.
- `require_admin_role`: 관리자 3역할만 통과(`USER`는 403). `app.api`가 `/api/v1/admin/*`의 보호
  API 라우터 전체에 건다(관리자 로그인은 예외, G4).
- `require_super_admin`: 최고관리자만 통과(메뉴 설정 API).

예:
    from app.permissions.catalog import Action, MenuKey
    from app.permissions.dependencies import require_permission

    @router.post(
        "/apply",
        dependencies=[Depends(require_permission(MenuKey.ADMIN_RESULTS, Action.APPLY))],
    )
    def apply(...): ...

    # 현재 회원이 필요하면
    def update(member: Annotated[Member, Depends(require_permission("admin_members", "update"))]):
"""

from collections.abc import Callable
from typing import Annotated

from fastapi import Depends

from app.auth.dependencies import CurrentMember
from app.core.db import DbSession
from app.core.errors import ForbiddenError
from app.members.constants import ADMIN_ROLE_CODES, RoleCode
from app.members.models import Member
from app.permissions import service
from app.permissions.catalog import MENU_SPEC_BY_KEY, Action, MenuKey


def _checked(menu_key: MenuKey | str, action: Action | str | None) -> tuple[str, Action | None]:
    """정의 시점(import 때)에 오타를 잡는다: 카탈로그에 있는 메뉴와 그 메뉴의 사용 가능한 기능만."""
    try:
        key = MenuKey(menu_key)
    except ValueError:
        raise ValueError(f"카탈로그에 없는 메뉴 키입니다: {menu_key}") from None
    if action is None:
        return key.value, None
    checked = Action(action)
    if checked not in MENU_SPEC_BY_KEY[key].actions:
        raise ValueError(f"메뉴 {key.value}에서 쓰지 않는 기능입니다: {checked.value}")
    return key.value, checked


def require_permission(
    menu_key: MenuKey | str, action: Action | str | None = None
) -> Callable[[Member, DbSession], Member]:
    """메뉴 접근권(과 `action`이 있으면 그 기능 실행권)을 확인하는 의존성을 만든다."""
    key, checked = _checked(menu_key, action)

    def dependency(member: CurrentMember, db: DbSession) -> Member:
        if not service.has_permission(db, member, key, checked):
            raise ForbiddenError()
        return member

    dependency.__name__ = f"require_permission_{key}_{checked.value if checked else 'access'}"
    return dependency


def require_menu_access(menu_key: MenuKey | str) -> Callable[[Member, DbSession], Member]:
    """기능 없이 메뉴 접근만 확인한다."""
    return require_permission(menu_key)


def require_admin_role(member: CurrentMember) -> Member:
    if member.role.role_code not in ADMIN_ROLE_CODES:
        raise ForbiddenError()
    return member


def require_super_admin(member: CurrentMember) -> Member:
    if member.role.role_code is not RoleCode.SUPER_ADMIN:
        raise ForbiddenError("최고관리자만 쓸 수 있습니다.")
    return member


SuperAdmin = Annotated[Member, Depends(require_super_admin)]
