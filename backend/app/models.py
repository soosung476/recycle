"""Alembic이 보는 모델 모음.

기능 폴더에 모델을 추가하면 여기서 import해 `Base.metadata`에 올린다. 예:
    from app.members.models import Member

    __all__ = ["Base", "Member"]
"""

from app.core.orm import Base

__all__ = ["Base"]
