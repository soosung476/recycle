"""OpenAPI 문서의 관리자 회원 관리 계약(스토리 ④ AC-12, F4: 프런트엔드가 `openapi.json`에서 타입
생성). 요청·응답 스키마와 실제로 나올 수 있는 오류 상태만 선언한다."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

MEMBERS = "/api/v1/admin/members"
MEMBER = f"{MEMBERS}/{{member_id}}"


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


@pytest.mark.parametrize(
    ("path", "method", "status", "schema", "body", "errors"),
    [
        (
            f"{MEMBERS}/search",
            "post",
            "200",
            "Page_AdminMemberItem_",
            "AdminMemberSearchRequest",
            {"400", "401", "403"},
        ),
        (
            MEMBERS,
            "post",
            "201",
            "AdminMemberDetail",
            "AdminCreateMemberRequest",
            {"400", "401", "403", "409"},
        ),
        (MEMBER, "get", "200", "AdminMemberDetail", None, {"400", "401", "403", "404"}),
        (
            MEMBER,
            "patch",
            "200",
            "AdminMemberDetail",
            "AdminUpdateMemberRequest",
            {"400", "401", "403", "404", "409"},
        ),
        (
            f"{MEMBER}/status",
            "put",
            "200",
            "AdminMemberDetail",
            "AdminMemberStatusRequest",
            {"400", "401", "403", "404", "409"},
        ),
        (
            f"{MEMBER}/role",
            "put",
            "200",
            "AdminMemberDetail",
            "AdminMemberRoleRequest",
            {"400", "401", "403", "404", "409"},
        ),
        (
            f"{MEMBER}/temporary-password",
            "post",
            "200",
            "TemporaryPasswordResponse",
            None,
            {"400", "401", "403", "404", "409"},
        ),
        (
            f"{MEMBER}/history",
            "post",
            "200",
            "Page_MemberHistoryItem_",
            "MemberHistoryRequest",
            {"400", "401", "403", "404"},
        ),
    ],
)
def test_every_member_route_declares_schemas_and_errors(
    openapi: dict[str, Any],
    path: str,
    method: str,
    status: str,
    schema: str,
    body: str | None,
    errors: set[str],
) -> None:
    operation = openapi["paths"][path][method]

    content = operation["responses"][status]["content"]["application/json"]["schema"]
    assert content == _ref(schema)
    assert schema in openapi["components"]["schemas"]
    assert set(operation["responses"]) == {status, "500"} | errors
    for error in errors:
        error_schema = operation["responses"][error]["content"]["application/json"]["schema"]
        assert error_schema == _ref("ErrorResponse")
    if body is None:
        assert "requestBody" not in operation
    else:
        request = operation["requestBody"]["content"]["application/json"]["schema"]
        assert request == _ref(body)
    assert "security" in operation  # 쿠키 인증
    assert operation["tags"] == ["admin-members"]


def test_delete_declares_204_without_body(openapi: dict[str, Any]) -> None:
    operation = openapi["paths"][MEMBER]["delete"]

    assert set(operation["responses"]) == {"204", "400", "401", "403", "404", "409", "500"}
    assert "content" not in operation["responses"]["204"]
    assert "requestBody" not in operation


def test_member_paths_have_exactly_the_new_methods(openapi: dict[str, Any]) -> None:
    paths = openapi["paths"]

    assert set(paths[MEMBERS]) == {"post"}
    assert set(paths[f"{MEMBERS}/search"]) == {"post"}
    assert set(paths[MEMBER]) == {"get", "patch", "delete"}
    for suffix, methods in (
        ("status", {"put"}),
        ("role", {"put"}),
        ("temporary-password", {"post"}),
        ("history", {"post"}),
    ):
        assert set(paths[f"{MEMBER}/{suffix}"]) == methods


def test_temporary_password_response_declares_no_store_header(openapi: dict[str, Any]) -> None:
    ok = openapi["paths"][f"{MEMBER}/temporary-password"]["post"]["responses"]["200"]

    assert "Cache-Control" in ok["headers"]


def test_component_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    assert set(schemas["AdminMemberItem"]["properties"]) == {
        "id",
        "login_id",
        "display_name",
        "email",
        "phone",
        "role",
        "status",
        "registered_via",
        "created_at",
        "manageable",
    }
    assert set(schemas["AdminMemberDetail"]["properties"]) == {
        "id",
        "login_id",
        "display_name",
        "email",
        "phone",
        "role",
        "status",
        "registered_via",
        "created_at",
        "updated_at",
        "must_change_password",
        "locked",
        "manageable",
    }
    assert set(schemas["AdminMemberDetail"]["required"]) == set(
        schemas["AdminMemberDetail"]["properties"]
    )
    for name in ("Page_AdminMemberItem_", "Page_MemberHistoryItem_"):
        assert set(schemas[name]["properties"]) == {"items", "total", "page", "size"}
    assert set(schemas["MemberHistoryItem"]["properties"]) == {
        "id",
        "action",
        "changed_fields",
        "previous_role",
        "new_role",
        "changed_by_login_id",
        "changed_by_display_name",
        "changed_at",
        "added_zone_ids",
        "removed_zone_ids",
    }
    assert set(schemas["AdminMemberSearchRequest"]["properties"]) == {
        "keyword",
        "role",
        "status",
        "page",
        "size",
    }
    assert set(schemas["AdminCreateMemberRequest"]["properties"]) == {
        "login_id",
        "display_name",
        "email",
        "phone",
        "password",
        "password_confirm",
    }
    assert set(schemas["AdminUpdateMemberRequest"]["properties"]) == {
        "display_name",
        "email",
        "phone",
    }
    assert schemas["TemporaryPasswordResponse"]["required"] == ["temporary_password"]
    assert "admin_create" in schemas["MemberHistoryAction"]["enum"]
    status = schemas["AdminMemberStatusRequest"]["properties"]["status"]
    assert status["$ref"] == _ref("AccountStatus")["$ref"]
    assert schemas["AccountStatus"]["enum"] == ["active", "inactive"]
    role = schemas["AdminMemberRoleRequest"]["properties"]["role"]
    assert role["$ref"] == _ref("ApiRole")["$ref"]
