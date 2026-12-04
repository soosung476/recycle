"""OpenAPI 문서의 인증·내 정보 계약(②-보정 AC-10, F4: 프런트엔드가 `openapi.json`에서 타입 생성)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _schema_ref(operation: dict[str, Any], status: str) -> str:
    return operation["responses"][status]["content"]["application/json"]["schema"]["$ref"]


@pytest.mark.parametrize(
    ("path", "method", "status", "schema"),
    [
        ("/api/v1/auth/login", "post", "200", "AuthSession"),
        ("/api/v1/admin/auth/login", "post", "200", "AuthSession"),
        ("/api/v1/auth/me", "get", "200", "AuthSession"),
        ("/api/v1/auth/refresh", "post", "200", "RefreshResponse"),
        ("/api/v1/me", "get", "200", "MyProfile"),
        ("/api/v1/me", "patch", "200", "MyProfile"),
    ],
)
def test_success_responses_declare_named_schemas(
    openapi: dict[str, Any], path: str, method: str, status: str, schema: str
) -> None:
    operation = openapi["paths"][path][method]

    assert _schema_ref(operation, status) == f"#/components/schemas/{schema}"


@pytest.mark.parametrize(
    ("path", "method", "status"),
    [
        ("/api/v1/me/password", "put", "204"),
        ("/api/v1/me/password/temporary", "put", "204"),
        ("/api/v1/auth/logout", "post", "204"),
        ("/api/v1/auth/signup", "post", "201"),
    ],
)
def test_body_less_success_responses_are_declared_without_content(
    openapi: dict[str, Any], path: str, method: str, status: str
) -> None:
    responses = openapi["paths"][path][method]["responses"]

    assert status in responses
    assert "content" not in responses[status]
    assert "200" not in responses


def test_me_paths_have_exactly_the_new_methods(openapi: dict[str, Any]) -> None:
    paths = openapi["paths"]

    assert set(paths["/api/v1/me"]) == {"get", "patch"}
    assert set(paths["/api/v1/me/password"]) == {"put"}
    assert set(paths["/api/v1/me/password/temporary"]) == {"put"}
    assert set(paths["/api/v1/admin/auth/login"]) == {"post"}


def test_removed_paths_are_not_documented(openapi: dict[str, Any]) -> None:
    paths = set(openapi["paths"])

    for removed in (
        "/api/v1/auth/admin-login",
        "/api/v1/me/profile",
        "/api/v1/auth/password/change-temporary",
    ):
        assert removed not in paths


def test_component_schemas_match_frontend_contract(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    session = schemas["AuthSession"]
    assert set(session["properties"]) == {"user", "access_expires_at"}
    assert set(session["required"]) == {"user", "access_expires_at"}
    user = schemas["AuthUser"]
    assert set(user["properties"]) == {
        "id",
        "login_id",
        "display_name",
        "role",
        "must_change_password",
    }
    assert set(user["required"]) == set(user["properties"])
    assert set(schemas["RefreshResponse"]["properties"]) == {"access_expires_at"}
    profile = schemas["MyProfile"]
    assert set(profile["properties"]) == {
        "login_id",
        "display_name",
        "email",
        "phone",
        "role",
        "status",
        "created_at",
        "registered_via",
    }
    assert set(profile["required"]) == set(profile["properties"])  # phone은 null 허용·필수 키
    assert schemas["ApiRole"]["enum"] == ["super_admin", "mid_admin", "admin", "user"]
    assert schemas["AccountStatus"]["enum"] == ["active", "inactive"]
    assert schemas["RegisteredVia"]["enum"] == ["self", "admin"]
    for name in (
        "LoginRequest",
        "SignupRequest",
        "UpdateMyProfileRequest",
        "ChangePasswordRequest",
        "ChangeTemporaryPasswordRequest",
    ):
        assert name in schemas
    assert set(schemas["UpdateMyProfileRequest"]["properties"]) == {
        "display_name",
        "email",
        "phone",
    }
    for kst_field in (
        session["properties"]["access_expires_at"],
        profile["properties"]["created_at"],
    ):
        assert kst_field["pattern"] == r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$"
