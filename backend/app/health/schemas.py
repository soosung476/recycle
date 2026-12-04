from typing import Literal

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: Literal["ok"] = Field(description="앱 상태")
    database: Literal["ok"] = Field(description="DB 확인 결과")
    db_result: int = Field(description="DB에서 실행한 SELECT 1의 결과", examples=[1])
