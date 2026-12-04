"""OpenAPI 문서의 관리자 조치 요청 목록·상세 계약(스토리 ⑧-1 AC-8, F4)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

BASE = "/api/v1/admin/requests"
PAGE = "Page_AdminInspectionRequestItem_"
ITEM_FIELDS = {
    "request_id",
    "bin_id",
    "bin_name",
    "zone_id",
    "zone_name",
    "reason",
    "status",
    "result",
    "result_reason",
    "requester",
    "created_at",
    "updated_at",
    "processed_by",
    "processed_at",
    "version",
}


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


def _errors(operation: dict[str, Any], errors: set[str]) -> None:
    assert set(operation["responses"]) == {"200", "500"} | errors
    for error in errors | {"500"}:
        schema = operation["responses"][error]["content"]["application/json"]["schema"]
        assert schema == _ref("ErrorResponse")


def _nullable_ref(prop: dict[str, Any], name: str) -> None:
    assert _ref(name) in prop["anyOf"]
    assert {"type": "null"} in prop["anyOf"]


def test_paths_have_only_the_two_methods(openapi: dict[str, Any]) -> None:
    paths = openapi["paths"]

    assert set(paths[f"{BASE}/list"]) == {"post"}
    assert set(paths[f"{BASE}/{{request_id}}"]) == {"get"}


def test_list_route(openapi: dict[str, Any]) -> None:
    operation = openapi["paths"][f"{BASE}/list"]["post"]

    assert operation["tags"] == ["admin-requests"]
    assert operation["summary"]
    assert "created_at desc" in operation["description"]
    body = operation["requestBody"]["content"]["application/json"]["schema"]
    assert body == _ref("AdminInspectionRequestListRequest")
    content = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert content == _ref(PAGE)
    _errors(operation, {"400", "401", "403"})


def test_detail_route(openapi: dict[str, Any]) -> None:
    operation = openapi["paths"][f"{BASE}/{{request_id}}"]["get"]

    assert operation["tags"] == ["admin-requests"]
    assert "INSPECTION_REQUEST_NOT_FOUND" in operation["description"]
    assert "requestBody" not in operation
    [param] = operation["parameters"]
    assert (param["name"], param["in"], param["required"]) == ("request_id", "path", True)
    assert param["schema"]["format"] == "uuid"
    content = operation["responses"]["200"]["content"]["application/json"]["schema"]
    assert content == _ref("AdminInspectionRequestDetail")
    _errors(operation, {"400", "401", "403", "404"})


def test_list_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    request = schemas["AdminInspectionRequestListRequest"]
    assert set(request["properties"]) == {"status", "keyword", "page", "size"}
    assert request["additionalProperties"] is False
    _nullable_ref(request["properties"]["status"], "InspectionStatus")
    assert schemas["InspectionStatus"]["enum"] == ["received", "reviewing", "done", "on_hold"]
    keyword = next(s for s in request["properties"]["keyword"]["anyOf"] if s.get("type"))
    assert keyword["maxLength"] == 50
    assert (request["properties"]["size"]["minimum"], request["properties"]["size"]["maximum"]) == (
        1,
        100,
    )

    page = schemas[PAGE]
    assert set(page["properties"]) == {"items", "total", "page", "size"}
    assert page["properties"]["items"]["items"] == _ref("AdminInspectionRequestItem")

    item = schemas["AdminInspectionRequestItem"]
    assert set(item["properties"]) == ITEM_FIELDS
    assert set(item["required"]) == ITEM_FIELDS
    assert item["properties"]["requester"]["$ref"] == _ref("MemberRef")["$ref"]
    _nullable_ref(item["properties"]["processed_by"], "MemberRef")
    assert set(schemas["MemberRef"]["properties"]) == {"member_id", "login_id", "display_name"}


def test_detail_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    detail = schemas["AdminInspectionRequestDetail"]
    assert set(detail["properties"]) == ITEM_FIELDS | {"bin", "latest", "history"}
    assert detail["properties"]["bin"]["$ref"] == _ref("BinInfo")["$ref"]
    assert set(schemas["BinInfo"]["properties"]) == {
        "bin_id",
        "bin_name",
        "zone_id",
        "zone_name",
        "bin_type",
        "threshold_pct",
    }
    _nullable_ref(detail["properties"]["latest"], "AdminInspectionLatest")
    assert set(schemas["AdminInspectionLatest"]["properties"]) == {
        "period_start",
        "period_end",
        "fill_pct",
        "excess_pct",
        "is_over_threshold",
        "measured_at",
        "last_collected_at",
    }
    assert detail["properties"]["history"]["items"] == _ref("AdminInspectionHistoryItem")
    history = schemas["AdminInspectionHistoryItem"]
    assert set(history["properties"]) == {
        "action",
        "from_status",
        "to_status",
        "result",
        "reason",
        "version",
        "actor",
        "created_at",
    }
    assert schemas["InspectionAction"]["enum"] == ["CREATE"]
