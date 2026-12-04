from datetime import UTC, datetime, timedelta
from typing import Annotated, Self

import pytest
from fastapi import APIRouter, FastAPI, Query
from fastapi.testclient import TestClient
from pydantic import BaseModel, ValidationError, model_validator

from app.core.errors import BadRequestError, ErrorCode
from app.core.kst import (
    INVALID_DATETIME_MESSAGE,
    KST,
    KSTDateTime,
    check_range,
    format_kst_datetime,
    in_range,
    now_kst,
)


class PeriodBody(BaseModel):
    period_start: KSTDateTime
    period_end: KSTDateTime
    memo_at: KSTDateTime | None = None

    @model_validator(mode="after")
    def _check_period(self) -> Self:
        check_range(self.period_start, self.period_end, field="period_end")
        return self


router = APIRouter(prefix="/api/v1/_test")


@router.post("/period", response_model=PeriodBody)
def echo_period(body: PeriodBody) -> PeriodBody:
    return body


# 쿼리 매개변수: FastAPI는 `x: T = Query()` 표기(기본값이 FieldInfo)에서 Annotated 메타데이터를
# 버리므로 세 표기를 모두 검사한다. 기본값은 모듈 변수로 두어 B008(기본값 함수 호출)을 피한다.
_AT_DEFAULT_QUERY = Query()
_AT_OPTIONAL_QUERY = Query(default=None)


@router.get("/at/annotated")
def at_annotated(at: Annotated[KSTDateTime, Query()]) -> dict[str, str]:
    return {"type": type(at).__name__, "at": format_kst_datetime(at)}


@router.get("/at/default")
def at_default(at: KSTDateTime = _AT_DEFAULT_QUERY) -> dict[str, str]:
    return {"type": type(at).__name__, "at": format_kst_datetime(at)}


@router.get("/at/optional")
def at_optional(at: KSTDateTime | None = _AT_OPTIONAL_QUERY) -> dict[str, str | None]:
    return {"at": format_kst_datetime(at) if at else None}


@pytest.fixture
def test_client(app: FastAPI) -> TestClient:
    app.include_router(router)
    with TestClient(app) as client:
        yield client


VALID = {"period_start": "2026-11-28 00:00:00", "period_end": "2026-11-28 12:00:00"}


def test_accepts_exact_format_and_serializes_same_format(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/period", json=VALID)

    assert response.status_code == 200
    assert response.json() == {
        "period_start": "2026-11-28 00:00:00",
        "period_end": "2026-11-28 12:00:00",
        "memo_at": None,
    }


@pytest.mark.parametrize(
    "value",
    [
        "2026-11-28T00:00:00",
        "2026-11-28 00:00:00+09:00",
        "2026-11-28 00:00:00Z",
        "2026-11-28 00:00:00.5",
        "2026-11-28",
        "2026-02-30 00:00:00",
        "2026-11-28 24:00:00",
        "2026-11-28 0:00:00",
        " 2026-11-28 00:00:00",
        "２０２６-11-28 00:00:00",
        "",
        20261128,
        None,
    ],
)
def test_rejects_invalid_datetime_with_400_and_field(
    test_client: TestClient, value: object
) -> None:
    response = test_client.post("/api/v1/_test/period", json={**VALID, "period_start": value})

    assert response.status_code == 400
    assert response.json() == {
        "code": "INVALID_DATETIME",
        "message": "YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.",
        "field": "period_start",
    }


@pytest.mark.parametrize("style", ["annotated", "default", "optional"])
def test_query_parameter_accepts_exact_format(test_client: TestClient, style: str) -> None:
    response = test_client.get(f"/api/v1/_test/at/{style}", params={"at": "2026-11-28 00:00:00"})

    assert response.status_code == 200
    assert response.json()["at"] == "2026-11-28 00:00:00"
    if style != "optional":
        assert response.json()["type"] == "datetime"  # 값은 일반 datetime


@pytest.mark.parametrize("style", ["annotated", "default", "optional"])
@pytest.mark.parametrize(
    "value",
    [
        "2026-11-28T00:00:00",
        "2026-11-28 00:00:00+09:00",
        "2026-11-28 00:00:00Z",
        "2026-11-28 00:00:00.5",
        "2026-11-28",
        "2026-02-30 00:00:00",
    ],
)
def test_query_parameter_rejects_invalid_datetime_in_every_style(
    test_client: TestClient, style: str, value: str
) -> None:
    # 회귀: `at: KSTDateTime = Query()` 표기에서 형식 검사가 빠져 200이 되던 문제
    response = test_client.get(f"/api/v1/_test/at/{style}", params={"at": value})

    assert response.status_code == 400
    assert response.json() == {
        "code": "INVALID_DATETIME",
        "message": "YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.",
        "field": "at",
    }


def test_optional_datetime_field_reports_its_own_name(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/period", json={**VALID, "memo_at": "2026-11-28"})

    assert response.status_code == 400
    assert response.json()["code"] == "INVALID_DATETIME"
    assert response.json()["field"] == "memo_at"


def test_optional_datetime_accepts_null_and_valid_value(test_client: TestClient) -> None:
    with_null = test_client.post("/api/v1/_test/period", json={**VALID, "memo_at": None})
    with_value = test_client.post(
        "/api/v1/_test/period", json={**VALID, "memo_at": "2028-02-29 23:59:59"}
    )

    assert with_null.json()["memo_at"] is None
    assert with_value.json()["memo_at"] == "2028-02-29 23:59:59"


@pytest.mark.parametrize(
    "period_end",
    ["2026-11-28 00:00:00", "2026-11-27 23:59:59"],
    ids=["start-equals-end", "start-after-end"],
)
def test_range_start_not_before_end_is_400_with_field(
    test_client: TestClient, period_end: str
) -> None:
    response = test_client.post("/api/v1/_test/period", json={**VALID, "period_end": period_end})

    assert response.status_code == 400
    assert response.json() == {
        "code": "INVALID_RANGE",
        "message": "시작 시각은 종료 시각보다 앞서야 합니다.",
        "field": "period_end",
    }


def test_check_range_raises_bad_request_with_field() -> None:
    start = datetime(2026, 11, 28, 0, 0, 0)
    check_range(start, start + timedelta(seconds=1), field="period_end")

    with pytest.raises(BadRequestError) as excinfo:
        check_range(start, start, field="to")
    assert excinfo.value.code == ErrorCode.INVALID_RANGE
    assert excinfo.value.field == "to"
    assert excinfo.value.status_code == 400


def test_in_range_includes_start_and_excludes_end() -> None:
    start, end = datetime(2026, 11, 28, 0, 0, 0), datetime(2026, 11, 28, 12, 0, 0)

    assert in_range(start, start, end)
    assert in_range(end - timedelta(seconds=1), start, end)
    assert not in_range(end, start, end)
    assert not in_range(start - timedelta(seconds=1), start, end)


def test_model_serialization_uses_kst_format_and_null() -> None:
    model = PeriodBody(
        period_start=datetime(2026, 11, 28, 0, 0, 0, 999_999),
        period_end=datetime(2026, 11, 28, 3, 0, 0, tzinfo=UTC),  # KST 12:00
    )

    assert model.model_dump(mode="json") == {
        "period_start": "2026-11-28 00:00:00",
        "period_end": "2026-11-28 12:00:00",
        "memo_at": None,
    }
    assert model.model_dump_json() == (
        '{"period_start":"2026-11-28 00:00:00","period_end":"2026-11-28 12:00:00","memo_at":null}'
    )


def test_direct_model_validation_error_type_and_message() -> None:
    with pytest.raises(ValidationError) as excinfo:
        PeriodBody.model_validate({**VALID, "period_start": "2026-11-28T00:00:00"})

    error = excinfo.value.errors()[0]
    assert error["type"] == "invalid_datetime"
    assert error["msg"] == INVALID_DATETIME_MESSAGE
    assert error["loc"] == ("period_start",)


def test_format_kst_datetime_converts_aware_values() -> None:
    aware = datetime(2026, 11, 27, 15, 0, 0, tzinfo=UTC)
    assert format_kst_datetime(aware) == "2026-11-28 00:00:00"


def test_now_kst_matches_current_kst_clock() -> None:
    value = now_kst()
    reference = datetime.now(KST).replace(tzinfo=None)

    assert value.tzinfo is None and value.microsecond == 0
    assert abs((reference - value).total_seconds()) < 2


def test_openapi_documents_datetime_as_formatted_string(test_client: TestClient) -> None:
    schema = test_client.get("/openapi.json").json()["components"]["schemas"]
    period = schema.get("PeriodBody") or schema["PeriodBody-Input"]
    start = period["properties"]["period_start"]

    assert start["type"] == "string"
    assert start["pattern"] == r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$"
