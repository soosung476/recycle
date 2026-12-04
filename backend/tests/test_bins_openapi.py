"""OpenAPI 문서의 수거함 목록·상세·점검 요청 계약(스토리 ⑦-2 AC-9, F4)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

USER = "/api/v1/bins"
ADMIN = "/api/v1/admin/bins"


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


_ROUTES = [
    ("filters", "get", "BinFiltersResponse", None, {"401", "403"}),
    ("list", "post", "BinListResponse", "BinListRequest", {"400", "401", "403"}),
    ("detail", "post", "BinDetailResponse", "BinDetailRequest", {"400", "401", "403", "404"}),
]


def _check(
    operation: dict[str, Any],
    status: str,
    response: str,
    request_body: str | None,
    errors: set[str],
) -> None:
    content = operation["responses"][status]["content"]["application/json"]["schema"]
    assert content == _ref(response)
    assert set(operation["responses"]) == {status, "500"} | errors
    for error in errors | {"500"}:
        schema = operation["responses"][error]["content"]["application/json"]["schema"]
        assert schema == _ref("ErrorResponse")
    if request_body is None:
        assert "requestBody" not in operation
    else:
        body = operation["requestBody"]["content"]["application/json"]["schema"]
        assert body == _ref(request_body)


@pytest.mark.parametrize(("base", "tag"), [(USER, "bins"), (ADMIN, "admin-bins")])
@pytest.mark.parametrize(("name", "method", "response", "request_body", "errors"), _ROUTES)
def test_bin_routes_declare_models_and_only_possible_errors(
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

    _check(operation, "200", response, request_body, errors)
    assert operation["tags"] == [tag]


def test_inspection_request_route(openapi: dict[str, Any]) -> None:
    operation = openapi["paths"][f"{USER}/inspection-requests"]["post"]

    _check(
        operation,
        "201",
        "InspectionRequestItem",
        "InspectionRequestCreate",
        {"400", "401", "403", "409"},
    )


def test_list_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    request = schemas["BinListRequest"]["properties"]
    assert set(request) == {
        "period_start",
        "zone_id",
        "bin_type",
        "tab",
        "status",
        "keyword",
        "sort",
        "page",
        "size",
    }
    assert schemas["BinTab"]["enum"] == ["recommended", "all", "unknown"]
    assert schemas["BinStatusFilter"]["enum"] == ["over", "normal"]
    assert schemas["BinSortKey"]["enum"] == [
        "bin_id",
        "bin_name",
        "zone",
        "fill_pct",
        "excess_pct",
        "measured_at",
        "last_collected_at",
    ]
    assert request["size"]["enum"] == [10, 20, 50]
    assert set(schemas["BinRow"]["properties"]) == {
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "bin_type",
        "fill_pct",
        "threshold_pct",
        "excess_pct",
        "is_over_threshold",
        "measured_at",
        "last_collected_at",
        "has_open_request",
    }
    assert set(schemas["BinListResult"]["properties"]) == {
        "files",
        "counts",
        "items",
        "total",
        "page",
        "size",
    }
    assert set(schemas["BinTabCounts"]["properties"]) == {"recommended", "all", "unknown"}
    assert set(schemas["BinFiltersResponse"]["properties"]) == {
        "scope",
        "zones",
        "periods",
        "default_period_start",
        "bin_types",
    }


def test_detail_and_request_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    assert set(schemas["BinDetailResponse"]["properties"]) == {
        "period_start",
        "period_end",
        "bin",
        "latest",
        "files",
        "points",
        "inspection",
    }
    assert set(schemas["BinInfo"]["properties"]) == {
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "bin_type",
        "threshold_pct",
    }
    assert set(schemas["BinLatestState"]["properties"]) == {
        "fill_pct",
        "excess_pct",
        "is_over_threshold",
        "measured_at",
        "last_collected_at",
    }
    assert set(schemas["BinInspection"]["properties"]) == {"has_open_request", "my_requests"}
    assert set(schemas["InspectionRequestItem"]["properties"]) == {
        "request_id",
        "bin_id",
        "reason",
        "status",
        "result",
        "result_reason",
        "created_at",
        "processed_at",
    }
    assert set(schemas["InspectionRequestCreate"]["properties"]) == {"bin_id", "reason"}
    assert schemas["InspectionStatus"]["enum"] == ["received", "reviewing", "done", "on_hold"]
    assert schemas["InspectionResult"]["enum"] == [
        "collection_needed",
        "site_check_needed",
        "on_hold",
    ]
