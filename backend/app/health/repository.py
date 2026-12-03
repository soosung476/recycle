from sqlalchemy import text
from sqlalchemy.orm import Session


def select_one(db: Session) -> int:
    """DB에 `SELECT 1`을 실행한다(데이터를 바꾸지 않음)."""
    return int(db.execute(text("SELECT 1")).scalar_one())
