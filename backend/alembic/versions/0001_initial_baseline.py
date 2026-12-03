"""initial baseline

최초 리비전(기준점). 공통 Base·믹스인만 있고 업무 테이블은 아직 없다.
업무 테이블은 이후 스토리가 추가한다. 예:
    uv run alembic revision --autogenerate --rev-id 0002 -m "..."

Revision ID: 0001
Revises:
Create Date: 2026-12-03 15:36:19.018656+09:00
"""

from collections.abc import Sequence

revision: str = "0001"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
