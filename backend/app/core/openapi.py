"""OpenAPI 오류 계약: 기본 422 응답을 없애고 400 `ErrorResponse`를 노출한다."""

from typing import Any

from fastapi import FastAPI

from app.core.errors import ErrorResponse

ERROR_SCHEMA_NAME = "ErrorResponse"
ERROR_SCHEMA_REF = {"$ref": f"#/components/schemas/{ERROR_SCHEMA_NAME}"}
_FASTAPI_VALIDATION_SCHEMAS = ("HTTPValidationError", "ValidationError")


def apply_error_contract(schema: dict[str, Any]) -> dict[str, Any]:
    """FastAPI가 만든 스키마를 그 자리에서 고친다(여러 번 불러도 결과가 같음)."""
    schemas = schema.setdefault("components", {}).setdefault("schemas", {})
    for name in _FASTAPI_VALIDATION_SCHEMAS:
        schemas.pop(name, None)
    schemas.setdefault(
        ERROR_SCHEMA_NAME,
        ErrorResponse.model_json_schema(ref_template="#/components/schemas/{model}"),
    )
    for path_item in schema.get("paths", {}).values():
        for operation in path_item.values():
            if not isinstance(operation, dict) or "responses" not in operation:
                continue
            responses = operation["responses"]
            if responses.pop("422", None) is not None:
                responses.setdefault(
                    "400",
                    {
                        "description": "입력 검증 실패",
                        "content": {"application/json": {"schema": ERROR_SCHEMA_REF}},
                    },
                )
    return schema


class ErrorContractFastAPI(FastAPI):
    """OpenAPI 문서에 오류 계약을 적용하는 FastAPI.

    인스턴스 속성으로 `app.openapi`를 바꿔 끼우지 않고 메서드를 재정의한다.
    FastAPI는 첫 호출 때 만든 스키마를 `openapi_schema`에 캐시하므로 같은 dict를 다시 고쳐도
    결과가 같다(`apply_error_contract`는 멱등).
    """

    def openapi(self) -> dict[str, Any]:
        return apply_error_contract(super().openapi())
