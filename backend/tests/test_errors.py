import json
import logging
import re
from pathlib import Path

import pymysql
import pytest
from fastapi import APIRouter, FastAPI, HTTPException, Query
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app.core.config import get_settings
from app.core.db import DbSession
from app.core.errors import (
    ERROR_CATALOG,
    AppError,
    BadRequestError,
    ConflictError,
    ErrorCode,
    ForbiddenError,
    NotFoundError,
    UnauthorizedError,
    field_path,
    validation_error_body,
)
from app.core.openapi import ErrorContractFastAPI
from app.factory import create_app

SECRET_PASSWORD = "TopSecret-Pa55word!"


class Item(BaseModel):
    name: str
    qty: int = Field(ge=1)


class SignupBody(BaseModel):
    login_id: str = Field(min_length=4, max_length=20)
    password: str = Field(min_length=8, max_length=12)
    items: list[Item] = []

    @field_validator("login_id")
    @classmethod
    def _no_space(cls, value: str) -> str:
        if " " in value:
            raise ValueError("아이디에 공백을 넣을 수 없습니다.")
        return value


router = APIRouter(prefix="/api/v1/_test")


@router.post("/signup")
def signup(body: SignupBody) -> dict[str, str]:
    return {"login_id": body.login_id}


class TagsBody(BaseModel):
    tags: dict[str, int]


@router.post("/tags")
def tags(body: TagsBody) -> dict[str, int]:
    return body.tags


@router.get("/search")
def search(limit: int = Query(ge=1, le=50)) -> dict[str, int]:
    return {"limit": limit}


@router.get("/raise/{kind}")
def raise_app_error(kind: str) -> None:
    errors: dict[str, AppError] = {
        "bad": BadRequestError("3행의 값이 올바르지 않습니다.", row=3),
        "unauthorized": UnauthorizedError(),
        "forbidden": ForbiddenError(),
        "not_found": NotFoundError(),
        "conflict": ConflictError("이미 쓰는 아이디입니다.", field="login_id"),
    }
    raise errors[kind]


@router.get("/teapot")
def teapot() -> None:
    raise HTTPException(status_code=418, detail="raw detail is not exposed")


@router.get("/boom")
def boom() -> None:
    raise RuntimeError("password='hunter2' internal detail must not leak")


@router.get("/bad-sql")
def bad_sql(db: DbSession) -> None:
    db.execute(text("SELECT secret_column FROM no_such_table_xyz WHERE password = 'hunter2'"))


@router.post("/db-error/{code}")
def db_error(code: int) -> None:
    statement = "UPDATE member SET password_hash = 'hunter2' WHERE secret_column = 1"
    raise OperationalError(statement, {}, pymysql.err.OperationalError(code, "Record has changed"))


@pytest.fixture
def test_client(app: FastAPI) -> TestClient:
    app.include_router(router)
    with TestClient(app) as client:
        yield client


# ---- AC-6: 입력 검증 실패는 400 {code, message, field}, 입력 원문 없음 ----


def test_body_validation_error_is_400_with_field_and_no_input(test_client: TestClient) -> None:
    response = test_client.post(
        "/api/v1/_test/signup", json={"login_id": "user01", "password": SECRET_PASSWORD}
    )

    assert response.status_code == 400
    assert response.json() == {
        "code": "VALIDATION_ERROR",
        "message": "12자 이하로 입력하세요.",
        "field": "password",
    }
    assert SECRET_PASSWORD not in response.text
    assert "input" not in response.text and "detail" not in response.text


def test_missing_field_reports_field_name(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/signup", json={"password": "abcdefgh"})

    assert response.status_code == 400
    assert response.json() == {
        "code": "VALIDATION_ERROR",
        "message": "필수 입력값입니다.",
        "field": "login_id",
    }


def test_nested_field_path_excludes_body_prefix(test_client: TestClient) -> None:
    body = {"login_id": "user01", "password": "abcdefgh", "items": [{"name": "a", "qty": 0}]}
    response = test_client.post("/api/v1/_test/signup", json=body)

    assert response.status_code == 400
    assert response.json()["field"] == "items.0.qty"
    assert response.json()["message"] == "1 이상이어야 합니다."


def test_value_error_message_from_validator_is_used(test_client: TestClient) -> None:
    response = test_client.post(
        "/api/v1/_test/signup", json={"login_id": "us er", "password": "abcdefgh"}
    )

    assert response.status_code == 400
    assert response.json() == {
        "code": "VALIDATION_ERROR",
        "message": "아이디에 공백을 넣을 수 없습니다.",
        "field": "login_id",
    }


def test_invalid_json_is_400_without_echoing_body(test_client: TestClient) -> None:
    raw = '{"login_id": "user01", "password": "' + SECRET_PASSWORD + '"'
    response = test_client.post(
        "/api/v1/_test/signup", content=raw, headers={"Content-Type": "application/json"}
    )

    assert response.status_code == 400
    assert response.json() == {
        "code": "VALIDATION_ERROR",
        "message": "요청 본문이 올바른 JSON이 아닙니다.",
    }
    assert SECRET_PASSWORD not in response.text


def test_query_validation_error_is_400_with_field(test_client: TestClient) -> None:
    response = test_client.get("/api/v1/_test/search", params={"limit": 999})

    assert response.status_code == 400
    assert response.json() == {
        "code": "VALIDATION_ERROR",
        "message": "50 이하여야 합니다.",
        "field": "limit",
    }


def test_dict_key_from_input_is_not_echoed_in_field(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/tags", json={"tags": {"MySecretP@ss": "x"}})

    assert response.status_code == 400
    assert response.json() == {
        "code": "VALIDATION_ERROR",
        "message": "정수를 입력하세요.",
        "field": "tags",
    }
    assert "MySecretP@ss" not in response.text


@pytest.mark.parametrize(
    ("loc", "expected"),
    [
        (("body", "items", 0, "qty"), "items.0.qty"),
        (("query", "limit"), "limit"),
        (("header", "x-request-id"), "x-request-id"),
        (("body", "tags", "MySecretP@ss"), "tags"),
        (("body", "tags", "two words", "[key]"), "tags"),
        (("body", "tags", "1"), "tags"),
        (("body", "at", "function-plain[parse_kst_datetime()]"), "at"),
        (("body",), None),
        ((), None),
    ],
)
def test_field_path_keeps_names_and_indexes_only(loc: tuple[object, ...], expected: str) -> None:
    assert field_path(loc) == expected


def test_validation_error_body_never_copies_input() -> None:
    errors = [
        {
            "type": "string_too_long",
            "loc": ("body", "password"),
            "msg": "String should have at most 12 characters",
            "input": SECRET_PASSWORD,
            "ctx": {"max_length": 12},
        }
    ]
    body = validation_error_body(errors)

    assert body == {
        "code": "VALIDATION_ERROR",
        "message": "12자 이하로 입력하세요.",
        "field": "password",
    }
    assert SECRET_PASSWORD not in json.dumps(body)


def test_unknown_validation_type_falls_back_to_generic_message() -> None:
    body = validation_error_body([{"type": "something_new", "loc": ("body", "x"), "msg": "?"}])
    assert body == {
        "code": "VALIDATION_ERROR",
        "message": "입력값이 올바르지 않습니다.",
        "field": "x",
    }


# ---- 앱 공통 예외(400·401·403·404·409) ----


@pytest.mark.parametrize(
    ("kind", "status", "expected"),
    [
        ("bad", 400, {"code": "BAD_REQUEST", "message": "3행의 값이 올바르지 않습니다.", "row": 3}),
        ("unauthorized", 401, {"code": "UNAUTHORIZED", "message": "로그인이 필요합니다."}),
        ("forbidden", 403, {"code": "FORBIDDEN", "message": "권한이 없습니다."}),
        ("not_found", 404, {"code": "NOT_FOUND", "message": "대상을 찾을 수 없습니다."}),
        (
            "conflict",
            409,
            {"code": "CONFLICT", "message": "이미 쓰는 아이디입니다.", "field": "login_id"},
        ),
    ],
)
def test_app_errors_map_to_status_and_body(
    test_client: TestClient, kind: str, status: int, expected: dict[str, object]
) -> None:
    response = test_client.get(f"/api/v1/_test/raise/{kind}")

    assert response.status_code == status
    assert response.json() == expected


def test_app_error_rejects_code_with_other_status() -> None:
    with pytest.raises(ValueError):
        ConflictError(code=ErrorCode.NOT_FOUND)


def test_every_error_code_has_catalog_entry() -> None:
    assert set(ERROR_CATALOG) == set(ErrorCode)
    assert {spec.status for spec in ERROR_CATALOG.values()} >= {400, 401, 403, 404, 409, 500}


def test_unknown_path_and_method_use_error_contract(test_client: TestClient) -> None:
    not_found = test_client.get("/api/v1/nothing-here")
    wrong_method = test_client.post("/api/v1/health")

    assert not_found.status_code == 404
    assert not_found.json() == {"code": "NOT_FOUND", "message": "대상을 찾을 수 없습니다."}
    assert wrong_method.status_code == 405
    assert wrong_method.json()["code"] == "METHOD_NOT_ALLOWED"


def test_unmapped_http_status_keeps_status_with_generic_code(test_client: TestClient) -> None:
    response = test_client.get("/api/v1/_test/teapot")

    assert response.status_code == 418
    assert response.json() == {"code": "HTTP_ERROR", "message": "요청을 처리할 수 없습니다."}


def test_empty_validation_errors_fall_back_to_generic_body() -> None:
    assert validation_error_body([]) == {
        "code": "VALIDATION_ERROR",
        "message": "입력값이 올바르지 않습니다.",
    }


# ---- AC-8: 처리되지 않은 예외는 500 {code, message, trace_id}만 ----


def _read_log() -> str:
    for handler in logging.getLogger().handlers:
        handler.flush()
    return Path(get_settings().log_file).read_text(encoding="utf-8")


def test_unhandled_exception_returns_500_without_details(test_client: TestClient) -> None:
    response = test_client.get("/api/v1/_test/boom")

    body = response.json()
    assert response.status_code == 500
    assert set(body) == {"code", "message", "trace_id"}
    assert body["code"] == "INTERNAL_ERROR"
    assert body["message"] == ERROR_CATALOG[ErrorCode.INTERNAL_ERROR].message
    assert body["trace_id"] == response.headers["X-Trace-Id"]
    for leaked in ("hunter2", "internal detail", "RuntimeError", "Traceback", "boom"):
        assert leaked not in response.text

    # 상세는 로그에만 남는다(추적 ID로 찾을 수 있음).
    log = _read_log()
    assert re.search(rf"\[{body['trace_id']}\].*RuntimeError", log)


def test_sql_error_returns_500_without_sql(test_client: TestClient) -> None:
    response = test_client.get("/api/v1/_test/bad-sql")

    assert response.status_code == 500
    assert set(response.json()) == {"code", "message", "trace_id"}
    for leaked in ("SELECT", "no_such_table_xyz", "secret_column", "hunter2", "ProgrammingError"):
        assert leaked not in response.text


@pytest.mark.parametrize("code", [1020, 1205, 1213])
def test_db_lock_conflict_is_409_concurrent_update_without_sql(
    test_client: TestClient, code: int
) -> None:
    response = test_client.post(f"/api/v1/_test/db-error/{code}")

    assert response.status_code == 409
    assert response.json() == {
        "code": "CONCURRENT_UPDATE",
        "message": ERROR_CATALOG[ErrorCode.CONCURRENT_UPDATE].message,
    }
    for leaked in ("UPDATE member", "password_hash", "hunter2", "secret_column", "Record has"):
        assert leaked not in response.text
    assert re.search(rf"DB 잠금 충돌로 처리하지 못함\({code}\)", _read_log())


def test_other_db_operational_error_stays_500(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/db-error/2013")  # 연결 끊김

    assert response.status_code == 500
    assert set(response.json()) == {"code", "message", "trace_id"}
    assert response.json()["code"] == "INTERNAL_ERROR"
    for leaked in ("UPDATE member", "hunter2", "OperationalError"):
        assert leaked not in response.text


# ---- AC-6: OpenAPI에 422가 없고 400 오류 스키마가 있다 ----


def test_openapi_replaces_422_with_400_error_schema(test_client: TestClient) -> None:
    schema = test_client.get("/openapi.json").json()

    assert '"422"' not in json.dumps(schema)
    assert "HTTPValidationError" not in schema["components"]["schemas"]
    assert "ValidationError" not in schema["components"]["schemas"]

    error_schema = schema["components"]["schemas"]["ErrorResponse"]
    assert {"code", "message", "field", "row", "trace_id"} <= set(error_schema["properties"])
    assert set(error_schema["required"]) == {"code", "message"}

    signup_400 = schema["paths"]["/api/v1/_test/signup"]["post"]["responses"]["400"]
    search_400 = schema["paths"]["/api/v1/_test/search"]["get"]["responses"]["400"]
    for response in (signup_400, search_400):
        ref = response["content"]["application/json"]["schema"]["$ref"]
        assert ref == "#/components/schemas/ErrorResponse"


def test_real_app_openapi_has_error_schema_and_no_422(client: TestClient) -> None:
    schema = client.get("/openapi.json").json()

    assert '"422"' not in json.dumps(schema)
    assert "ErrorResponse" in schema["components"]["schemas"]
    health = schema["paths"]["/api/v1/health"]["get"]["responses"]
    assert health["500"]["content"]["application/json"]["schema"]["$ref"].endswith("/ErrorResponse")


def test_openapi_override_is_a_method_not_an_instance_attribute() -> None:
    # 회귀: `app.openapi = ...` 인스턴스 속성 교체(형 검사 억제 주석 필요) 대신 메서드를 재정의한다.
    app = create_app()

    assert isinstance(app, ErrorContractFastAPI)
    assert "openapi" not in vars(app)
    first = app.openapi()
    assert app.openapi() is first  # FastAPI 캐시를 그대로 쓰고, 다시 불러도 결과가 같다
    assert '"422"' not in json.dumps(first)
    assert "ErrorResponse" in first["components"]["schemas"]
