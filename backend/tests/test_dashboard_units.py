"""대시보드 지표·범위 조건 단위 테스트(스토리 ⑦-1 R-4 over_rate_pct, R-1 범위 조건)."""

from datetime import datetime

import pytest
from sqlalchemy import false, true
from sqlalchemy.dialects import mysql

from app.core.errors import BadRequestError, ErrorCode
from app.dashboard.service import over_rate_pct
from app.results.models import ResultBinLatest
from app.results.period import PeriodStartRequest, period_end_of
from app.zones.scope import zone_condition
from app.zones.service import ALL_ZONES, ZoneScope


@pytest.mark.parametrize(
    ("over", "measurements", "expected"),
    [
        (0, 0, None),  # 관측이 없으면 0%가 아니라 null
        (0, 5, 0.0),
        (21, 393, 21 / 393 * 100),  # 반올림하지 않는다
        (3, 3, 100.0),
    ],
)
def test_over_rate_pct(over: int, measurements: int, expected: float | None) -> None:
    assert over_rate_pct(over, measurements) == expected


def test_period_end_is_twelve_hours_after_start() -> None:
    assert period_end_of(datetime(2026, 11, 28, 0, 0, 0)) == datetime(2026, 11, 28, 12, 0, 0)
    assert period_end_of(datetime(2026, 11, 28, 13, 0, 0)) == datetime(2026, 11, 29, 1, 0, 0)


@pytest.mark.parametrize("period_start", ["9999-12-31 12:00:00", "9999-12-31 23:00:00"])
def test_period_start_whose_end_overflows_is_rejected(period_start: str) -> None:
    """시작 + 12시간이 날짜 범위를 넘으면 OverflowError(500)가 아니라 400 period_start."""
    with pytest.raises(BadRequestError) as caught:
        PeriodStartRequest.model_validate({"period_start": period_start})

    assert caught.value.code == ErrorCode.VALIDATION_ERROR
    assert caught.value.field == "period_start"


def test_latest_representable_period_start_has_period_end() -> None:
    request = PeriodStartRequest.model_validate({"period_start": "9999-12-31 11:00:00"})

    assert request.period_end == datetime(9999, 12, 31, 23, 0, 0)


def test_zone_condition_by_scope() -> None:
    column = ResultBinLatest.zone_id
    assigned = ZoneScope(all_zones=False, zone_ids=frozenset({"PZ002", "PZ001"}))

    assert zone_condition(column, ALL_ZONES).compare(true())  # 전체: 조건 없음
    assert zone_condition(column, ZoneScope(all_zones=False)).compare(false())  # 행 없음
    condition = zone_condition(column, assigned)
    compiled = condition.compile(dialect=mysql.dialect(), compile_kwargs={"literal_binds": True})
    assert str(compiled) == "result_bin_latest.zone_id IN ('PZ001', 'PZ002')"
