"""OpenAPI 문서의 대시보드 계약(스토리 ⑦-1 AC-7, F4: 프런트엔드가 `openapi.json`에서 타입 생성)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

USER = "/api/v1/dashboard"
ADMIN = "/api/v1/admin/dashboard"
KST_PATTERN = r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$"


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


_ROUTES = [
    ("filters", "get", "DashboardFiltersResponse", None, {"401", "403"}),
    (
        "summary",
        "post",
        "DashboardSummaryResponse",
        "DashboardSummaryRequest",
        {"400", "401", "403"},
    ),
    (
        "bin-hourly",
        "post",
        "DashboardBinHourlyResponse",
        "DashboardBinHourlyRequest",
        {"400", "401", "403"},
    ),
]


@pytest.mark.parametrize(("base", "tag"), [(USER, "dashboard"), (ADMIN, "admin-dashboard")])
@pytest.mark.parametrize(("name", "method", "response", "request_body", "errors"), _ROUTES)
def test_routes_declare_models_and_only_possible_errors(
    openapi: dict[str, Any],
    base: str,
    tag: str,
    name: str,
    method: str,
    response: str,
    request_body: str | None,
    errors: set[str],
) -> None:
    operation = openapi["paths"][f"{base}/{name}"][method]

    content = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert content == _ref(response)
    assert set(operation["responses"]) == {"200", "500"} | errors
    for error in errors | {"500"}:
        error_content = operation["responses"][error]["content"]
        assert error_content == {"application/json": {"schema": _ref("ErrorResponse")}}
    if request_body is None:
        assert "requestBody" not in operation
    else:
        body = operation["requestBody"]
        assert body["required"] is True
        assert body["content"] == {"application/json": {"schema": _ref(request_body)}}
    assert "security" in operation
    assert operation["tags"] == [tag]


def test_paths_have_exactly_the_new_methods(openapi: dict[str, Any]) -> None:
    paths = openapi["paths"]

    for base in (USER, ADMIN):
        assert {path for path in paths if path.startswith(f"{base}/")} == {
            f"{base}/filters",
            f"{base}/summary",
            f"{base}/bin-hourly",
        }
        assert set(paths[f"{base}/filters"]) == {"get"}
        assert set(paths[f"{base}/summary"]) == {"post"}
        assert set(paths[f"{base}/bin-hourly"]) == {"post"}


def _nullable(schema: dict[str, Any]) -> bool:
    return {"type": "null"} in schema.get("anyOf", [])


def test_filters_schema(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    filters = schemas["DashboardFiltersResponse"]
    assert set(filters["properties"]) == {"scope", "zones", "periods", "default_period_start"}
    assert set(filters["required"]) == set(filters["properties"])
    assert filters["properties"]["scope"]["$ref"] == _ref("DashboardScope")["$ref"]
    assert schemas["DashboardScope"]["enum"] == ["all", "assigned"]
    assert filters["properties"]["zones"]["items"] == _ref("DashboardZone")
    assert filters["properties"]["periods"]["items"] == _ref("DashboardPeriod")
    default = filters["properties"]["default_period_start"]
    assert _nullable(default)
    assert default["anyOf"][0]["pattern"] == KST_PATTERN
    assert set(schemas["DashboardZone"]["properties"]) == {"zone_id", "zone_name"}
    period = schemas["DashboardPeriod"]
    assert set(period["properties"]) == {"period_start", "period_end", "uploaded_at"}
    assert period["properties"]["uploaded_at"]["pattern"] == KST_PATTERN


def test_summary_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    request = schemas["DashboardSummaryRequest"]
    assert set(request["properties"]) == {"period_start", "zone_id"}
    assert request["required"] == ["period_start"]
    assert request["additionalProperties"] is False
    assert request["properties"]["period_start"]["pattern"] == KST_PATTERN
    assert _nullable(request["properties"]["zone_id"])

    response = schemas["DashboardSummaryResponse"]
    assert set(response["properties"]) == {"period_start", "period_end", "result"}
    assert set(response["required"]) == {"period_start", "period_end", "result"}
    assert response["properties"]["result"]["anyOf"] == [
        _ref("DashboardSummaryResult"),
        {"type": "null"},
    ]

    counts = {
        "bin_count",
        "over_bin_count",
        "unknown_bin_count",
        "measurement_count",
        "over_count",
        "over_rate_pct",
    }
    result = schemas["DashboardSummaryResult"]
    assert set(result["properties"]) == {"files", "zones", "bins"} | counts
    assert set(result["required"]) == set(result["properties"])
    for name in counts - {"over_rate_pct"}:
        assert result["properties"][name]["type"] == "integer"
    assert result["properties"]["over_rate_pct"]["anyOf"] == [{"type": "number"}, {"type": "null"}]
    assert result["properties"]["files"]["items"] == _ref("DashboardFile")
    assert result["properties"]["zones"]["items"] == _ref("DashboardZoneSummary")
    assert result["properties"]["bins"]["items"] == _ref("DashboardBin")
    assert set(schemas["DashboardFile"]["properties"]) == {
        "result_type",
        "file_name",
        "uploaded_at",
    }
    zone = schemas["DashboardZoneSummary"]
    assert set(zone["properties"]) == {"zone_id", "zone_name"} | counts
    assert set(zone["required"]) == set(zone["properties"])
    bin_item = schemas["DashboardBin"]
    assert set(bin_item["properties"]) == {
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "threshold_pct",
    }
    assert bin_item["properties"]["threshold_pct"]["type"] == "number"


def test_bin_hourly_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    request = schemas["DashboardBinHourlyRequest"]
    assert set(request["properties"]) == {"period_start", "bin_id"}
    assert set(request["required"]) == {"period_start", "bin_id"}
    assert request["additionalProperties"] is False
    bin_id = request["properties"]["bin_id"]
    assert (bin_id["type"], bin_id["minLength"], bin_id["maxLength"]) == ("string", 1, 50)

    response = schemas["DashboardBinHourlyResponse"]
    assert set(response["properties"]) == {"period_start", "period_end", "bin", "points"}
    assert set(response["required"]) == set(response["properties"])
    assert response["properties"]["bin"] == _ref("DashboardBinInfo")
    assert response["properties"]["points"]["items"] == _ref("DashboardHourlyPoint")
    assert set(schemas["DashboardBinInfo"]["properties"]) == {
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "threshold_pct",
    }
    point = schemas["DashboardHourlyPoint"]
    assert set(point["properties"]) == {
        "hour_start",
        "measurement_count",
        "over_count",
        "avg_fill_pct",
    }
    assert point["properties"]["hour_start"]["pattern"] == KST_PATTERN
    assert point["properties"]["measurement_count"]["type"] == "integer"
    assert point["properties"]["avg_fill_pct"]["type"] == "number"
