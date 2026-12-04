"""OpenAPI 문서의 권한·메뉴 계약(스토리 ③ AC-10, F4: 프런트엔드가 `openapi.json`에서 타입 생성)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

PERMISSIONS = "/api/v1/admin/permissions"


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _json_schema(operation: dict[str, Any], status: str) -> dict[str, Any]:
    return operation["responses"][status]["content"]["application/json"]["schema"]


@pytest.mark.parametrize(
    ("path", "method", "status", "schema", "body"),
    [
        ("/api/v1/auth/permissions", "get", "200", "PermissionsResponse", None),
        (f"{PERMISSIONS}/roles", "get", "200", "RoleListResponse", None),
        (f"{PERMISSIONS}/roles/{{role}}", "get", "200", "RolePermissionsResponse", None),
        (
            f"{PERMISSIONS}/roles/{{role}}/menus/{{menu_key}}/access",
            "put",
            "200",
            "PermissionChangeResponse",
            "GrantRequest",
        ),
        (
            f"{PERMISSIONS}/roles/{{role}}/menus/{{menu_key}}/actions/{{action}}",
            "put",
            "200",
            "PermissionChangeResponse",
            "GrantRequest",
        ),
        (
            f"{PERMISSIONS}/delegations/search",
            "post",
            "200",
            "Page_DelegationItem_",
            "DelegationSearchRequest",
        ),
        (f"{PERMISSIONS}/delegations", "post", "201", "DelegationItem", "CreateDelegationRequest"),
        (
            f"{PERMISSIONS}/delegations/{{delegation_id}}",
            "patch",
            "200",
            "DelegationItem",
            "UpdateDelegationRequest",
        ),
        (
            f"{PERMISSIONS}/history/search",
            "post",
            "200",
            "Page_PermissionHistoryItem_",
            "HistorySearchRequest",
        ),
        ("/api/v1/admin/menus", "get", "200", "AdminMenuTree", None),
        ("/api/v1/admin/menus/{menu_key}", "patch", "200", "AdminMenuNode", "UpdateMenuRequest"),
    ],
)
def test_every_permission_route_declares_request_and_response_schemas(
    openapi: dict[str, Any],
    path: str,
    method: str,
    status: str,
    schema: str,
    body: str | None,
) -> None:
    operation = openapi["paths"][path][method]

    assert _json_schema(operation, status) == {"$ref": f"#/components/schemas/{schema}"}
    assert schema in openapi["components"]["schemas"]
    assert "422" not in operation["responses"]
    assert {"401", "403"} <= set(operation["responses"]) or path == "/api/v1/auth/permissions"
    if body is None:
        assert "requestBody" not in operation
    else:
        request = operation["requestBody"]["content"]["application/json"]["schema"]
        assert request == {"$ref": f"#/components/schemas/{body}"}
    assert "security" in operation  # 쿠키 인증


def test_menu_node_matches_frontend_contract(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    node = schemas["MenuNode"]
    assert set(node["properties"]) == {"key", "name", "path", "children", "actions"}
    assert set(node["required"]) == set(node["properties"])
    assert node["properties"]["children"]["items"] == {"$ref": "#/components/schemas/MenuNode"}
    assert node["properties"]["actions"]["items"] == {"$ref": "#/components/schemas/Action"}
    assert schemas["PermissionsResponse"]["required"] == ["menus"]
    assert schemas["Action"]["enum"] == [
        "read",
        "create",
        "update",
        "delete",
        "download",
        "apply",
        "status",
    ]
    assert schemas["Scope"]["enum"] == ["access", *schemas["Action"]["enum"]]
    assert schemas["HistoryKind"]["enum"] == ["permission", "menu", "delegation"]
    assert schemas["ApiMenuArea"]["enum"] == ["user", "admin"]


def test_list_responses_use_the_common_page_shape(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    for name in ("Page_DelegationItem_", "Page_PermissionHistoryItem_"):
        assert set(schemas[name]["properties"]) == {"items", "total", "page", "size"}
    assert set(schemas["DelegationItem"]["properties"]) == {
        "id",
        "grantee_role",
        "target_role",
        "menu_key",
        "menu_name",
        "scope",
        "is_active",
        "changed_by_login_id",
        "changed_by_display_name",
        "changed_at",
    }
    assert set(schemas["PermissionHistoryItem"]["properties"]) == {
        "id",
        "kind",
        "role",
        "target_role",
        "menu_key",
        "menu_name",
        "scope",
        "granted",
        "before",
        "after",
        "changed_by_login_id",
        "changed_by_display_name",
        "changed_at",
    }
    history_search = schemas["HistorySearchRequest"]["properties"]
    assert {"role", "menu_key", "kind", "changed_from", "changed_to", "page", "size"} == set(
        history_search
    )
