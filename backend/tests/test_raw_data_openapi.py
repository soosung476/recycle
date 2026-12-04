"""OpenAPI 문서의 별도 데이터 관리·구역·담당 구역 계약(스토리 ⑤ AC-7, F4)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

RAW = "/api/v1/admin/raw-data"
ZONES = "/api/v1/admin/zones"
MEMBER_ZONES = "/api/v1/admin/members/{member_id}/zones"


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


@pytest.mark.parametrize(
    ("path", "method", "schema", "body", "errors", "tag"),
    [
        (f"{RAW}/files", "get", "RawDataFilesResponse", None, {"401", "403"}, "admin-raw-data"),
        (
            f"{RAW}/bins/search",
            "post",
            "Page_RawBinItem_",
            "RawBinSearchRequest",
            {"400", "401", "403"},
            "admin-raw-data",
        ),
        (
            f"{RAW}/measurements/search",
            "post",
            "Page_RawMeasurementItem_",
            "RawMeasurementSearchRequest",
            {"400", "401", "403"},
            "admin-raw-data",
        ),
        (
            f"{RAW}/collections/search",
            "post",
            "Page_RawCollectionItem_",
            "RawCollectionSearchRequest",
            {"400", "401", "403"},
            "admin-raw-data",
        ),
        (ZONES, "get", "ZoneListResponse", None, {"401", "403"}, "admin-zones"),
        (
            MEMBER_ZONES,
            "get",
            "MemberZonesResponse",
            None,
            {"400", "401", "403", "404"},
            "admin-members",
        ),
        (
            MEMBER_ZONES,
            "put",
            "MemberZonesResponse",
            "AssignZonesRequest",
            {"400", "401", "403", "404", "409"},
            "admin-members",
        ),
    ],
)
def test_new_routes_declare_schemas_and_errors(
    openapi: dict[str, Any],
    path: str,
    method: str,
    schema: str,
    body: str | None,
    errors: set[str],
    tag: str,
) -> None:
    operation = openapi["paths"][path][method]

    content = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert content == _ref(schema)
    assert schema in openapi["components"]["schemas"]
    assert set(operation["responses"]) == {"200", "500"} | errors
    for error in errors:
        error_schema = operation["responses"][error]["content"]["application/json"]["schema"]
        assert error_schema == _ref("ErrorResponse")
    if body is None:
        assert "requestBody" not in operation
    else:
        request = operation["requestBody"]["content"]["application/json"]["schema"]
        assert request == _ref(body)
    assert "security" in operation
    assert operation["tags"] == [tag]


def test_new_paths_have_exactly_the_new_methods(openapi: dict[str, Any]) -> None:
    paths = openapi["paths"]

    assert set(paths[f"{RAW}/files"]) == {"get"}
    for kind in ("bins", "measurements", "collections"):
        assert set(paths[f"{RAW}/{kind}/search"]) == {"post"}
    assert set(paths[ZONES]) == {"get"}
    assert set(paths[MEMBER_ZONES]) == {"get", "put"}


def test_component_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]
    source = {"file_name", "source_row", "loaded_at"}

    assert set(schemas["RawDataFilesResponse"]["properties"]) == {"files"}
    assert set(schemas["RawDataFile"]["properties"]) == {
        "kind",
        "table",
        "headers",
        "row_count",
        "last_loaded_at",
        "loads",
    }
    assert set(schemas["RawDataLoadItem"]["properties"]) == {
        "id",
        "file_name",
        "loaded_at",
        "total_rows",
        "inserted",
        "duplicates",
        "conflicts",
        "errors",
    }
    assert schemas["RawKind"]["enum"] == ["master", "measurements", "collections"]
    assert set(schemas["RawBinItem"]["properties"]) == {
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "bin_type",
        "threshold_pct",
        *source,
    }
    assert set(schemas["RawMeasurementItem"]["properties"]) == {
        "measurement_id",
        "bin_id",
        "measured_at",
        "fill_pct",
        *source,
    }
    assert set(schemas["RawCollectionItem"]["properties"]) == {
        "collection_id",
        "bin_id",
        "collected_at",
        *source,
    }
    assert set(schemas["RawBinSearchRequest"]["properties"]) == {
        "loaded_from",
        "loaded_to",
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "bin_type",
        "threshold_min",
        "threshold_max",
        "page",
        "size",
    }
    assert set(schemas["RawMeasurementSearchRequest"]["properties"]) == {
        "measured_from",
        "measured_to",
        "measurement_id",
        "bin_id",
        "fill_min",
        "fill_max",
        "page",
        "size",
    }
    assert set(schemas["RawCollectionSearchRequest"]["properties"]) == {
        "collected_from",
        "collected_to",
        "collection_id",
        "bin_id",
        "page",
        "size",
    }
    for name in ("Page_RawBinItem_", "Page_RawMeasurementItem_", "Page_RawCollectionItem_"):
        assert set(schemas[name]["properties"]) == {"items", "total", "page", "size"}
    assert set(schemas["ZoneItem"]["properties"]) == {"zone_id", "zone_name", "bin_count"}
    assert set(schemas["ZoneListResponse"]["properties"]) == {"zones"}
    assert set(schemas["MemberZoneItem"]["properties"]) == {"zone_id", "zone_name"}
    assert set(schemas["MemberZonesResponse"]["properties"]) == {"zones"}
    assert schemas["AssignZonesRequest"]["required"] == ["zone_ids"]
    assert "assign_zones" in schemas["MemberHistoryAction"]["enum"]
    measured_at = schemas["RawMeasurementItem"]["properties"]["measured_at"]
    assert measured_at["pattern"] == r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$"
