"""구역 목록·담당 구역 API 스키마(F4).

구역은 raw_bins의 (zone_id, zone_name)에서 얻는다. 이름이 같은 구역(예: 운정1동 행정복지센터
PZ002·PZ005)도 zone_id로 구분해 그대로 준다(화면 표시용 ID 붙이기는 프런트엔드, S4).
"""

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.raw_data.constants import ID_MAX

# 한 번에 배정할 수 있는 구역 수 상한(샘플은 15구역)
ZONE_IDS_MAX = 200


class ZoneItem(BaseModel):
    zone_id: str = Field(examples=["PZ001"])
    zone_name: str = Field(examples=["금촌2동 행정복지센터"])
    bin_count: int = Field(description="그 구역의 수거함 수(raw_bins 행 수)")


class ZoneListResponse(BaseModel):
    zones: list[ZoneItem] = Field(description="zone_id 오름차순")


class MemberZoneItem(BaseModel):
    zone_id: str = Field(examples=["PZ001"])
    zone_name: str = Field(examples=["금촌2동 행정복지센터"])


class MemberZonesResponse(BaseModel):
    zones: list[MemberZoneItem] = Field(description="담당 구역(zone_id 오름차순)")


class AssignZonesRequest(BaseModel):
    """담당 구역 전체 교체. 빈 배열이면 모두 해제한다."""

    model_config = ConfigDict(extra="forbid")

    zone_ids: list[str] = Field(
        max_length=ZONE_IDS_MAX,
        description="배정할 zone_id 전체(앞뒤 공백 제거, 중복·raw_bins에 없는 값은 400)",
        examples=[["PZ001", "PZ002"]],
    )

    @field_validator("zone_ids")
    @classmethod
    def _check_zone_ids(cls, values: list[str]) -> list[str]:
        stripped = [value.strip() for value in values]
        if any(not value or len(value) > ID_MAX for value in stripped):
            raise ValueError(f"구역 ID는 1~{ID_MAX}자여야 합니다.")
        if len(set(stripped)) != len(stripped):
            raise ValueError("같은 구역을 두 번 넣을 수 없습니다.")
        return stripped
