"""OpenAPI 문서의 전처리 결과 업로드·반영·현재 결과 계약(스토리 ⑥-1 AC-9·⑥-2 AC-10, F4)."""

from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.errors import ERROR_CATALOG, ErrorCode

RESULTS = "/api/v1/admin/results"
UPLOADS = f"{RESULTS}/uploads"
BATCHES = f"{RESULTS}/batches"
BATCH = f"{BATCHES}/{{batch_id}}"
CANCEL = f"{BATCH}/cancel"
APPLY = f"{BATCH}/apply"
ACTIVE = f"{RESULTS}/active"
LATEST_SEARCH = f"{RESULTS}/bin-latest/search"
HOURLY_SEARCH = f"{RESULTS}/bin-hourly/search"
ERRORS_CSV = f"{UPLOADS}/{{upload_id}}/errors.csv"
TAG = "admin-results"


@pytest.fixture
def openapi(client: TestClient) -> dict[str, Any]:
    response = client.get("/openapi.json")
    assert response.status_code == 200
    return response.json()


def _ref(name: str) -> dict[str, str]:
    return {"$ref": f"#/components/schemas/{name}"}


@pytest.mark.parametrize(
    ("path", "method", "success", "schema", "errors"),
    [
        (UPLOADS, "post", "201", "ResultBatchView", {"400", "401", "403", "404", "409", "429"}),
        (BATCHES, "get", "200", "ResultBatchListResponse", {"401", "403"}),
        (BATCH, "get", "200", "ResultBatchView", {"400", "401", "403", "404"}),
        (CANCEL, "post", "200", "ResultBatchView", {"400", "401", "403", "404", "409"}),
        (APPLY, "post", "200", "ResultApplyResponse", {"400", "401", "403", "404", "409"}),
        (ACTIVE, "get", "200", "ActiveResultsResponse", {"401", "403"}),
        (LATEST_SEARCH, "post", "200", "Page_BinLatestItem_", {"400", "401", "403"}),
        (HOURLY_SEARCH, "post", "200", "Page_BinHourlyItem_", {"400", "401", "403"}),
    ],
)
def test_json_routes_declare_schemas_and_errors(
    openapi: dict[str, Any],
    path: str,
    method: str,
    success: str,
    schema: str,
    errors: set[str],
) -> None:
    operation = openapi["paths"][path][method]

    content = operation["responses"][success]["content"]["application/json"]["schema"]
    assert content == _ref(schema)
    assert set(operation["responses"]) == {success, "500"} | errors
    for error in errors | {"500"}:
        error_content = operation["responses"][error]["content"]
        assert error_content == {"application/json": {"schema": _ref("ErrorResponse")}}
    assert "security" in operation
    assert operation["tags"] == [TAG]


def test_paths_have_exactly_the_new_methods(openapi: dict[str, Any]) -> None:
    paths = openapi["paths"]

    assert {path for path in paths if path.startswith(RESULTS)} == {
        UPLOADS,
        BATCHES,
        BATCH,
        CANCEL,
        APPLY,
        ACTIVE,
        LATEST_SEARCH,
        HOURLY_SEARCH,
        ERRORS_CSV,
    }
    assert set(paths[UPLOADS]) == {"post"}
    assert set(paths[BATCHES]) == {"get"}
    assert set(paths[BATCH]) == {"get"}
    assert set(paths[CANCEL]) == {"post"}
    assert set(paths[APPLY]) == {"post"}
    assert set(paths[ACTIVE]) == {"get"}
    assert set(paths[LATEST_SEARCH]) == {"post"}
    assert set(paths[HOURLY_SEARCH]) == {"post"}
    assert set(paths[ERRORS_CSV]) == {"get"}


def test_upload_is_multipart_form(openapi: dict[str, Any]) -> None:
    operation = openapi["paths"][UPLOADS]["post"]
    schemas = openapi["components"]["schemas"]

    body = operation["requestBody"]
    assert body["required"] is True
    assert body["content"] == {"multipart/form-data": {"schema": _ref("ResultUploadForm")}}
    form = schemas["ResultUploadForm"]
    assert set(form["properties"]) == {"file", "result_type", "pin_name", "batch_id"}
    assert form["required"] == ["file", "result_type", "pin_name"]
    assert form["properties"]["file"]["type"] == "string"
    assert form["properties"]["file"]["contentMediaType"] == "application/octet-stream"
    assert form["properties"]["result_type"]["$ref"] == "#/components/schemas/ResultType"
    pin = form["properties"]["pin_name"]
    assert (pin["minLength"], pin["maxLength"]) == (1, 100)
    assert {"type": "string", "format": "uuid"} in form["properties"]["batch_id"]["anyOf"]


def test_rate_limited_response_declares_retry_after(openapi: dict[str, Any]) -> None:
    response = openapi["paths"][UPLOADS]["post"]["responses"]["429"]

    assert response["headers"]["Retry-After"]["schema"] == {"type": "integer"}
    assert "RATE_LIMITED" in response["description"]


def test_error_csv_route_declares_text_csv_and_json_errors(openapi: dict[str, Any]) -> None:
    operation = openapi["paths"][ERRORS_CSV]["get"]
    responses = operation["responses"]

    assert responses["200"]["content"] == {"text/csv": {"schema": {"type": "string"}}}
    assert set(responses) == {"200", "400", "401", "403", "404", "500"}
    for error in ("400", "401", "403", "404", "500"):
        assert responses[error]["content"] == {
            "application/json": {"schema": _ref("ErrorResponse")}
        }
    assert operation["tags"] == [TAG]
    assert "security" in operation


def test_component_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]
    kst = r"^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$"

    assert schemas["ResultType"]["enum"] == ["bin_latest", "bin_hourly"]
    assert schemas["ResultBatchState"]["enum"] == [
        "pending",
        "cancelled",
        "expired",
        "applied",
        "superseded",
    ]
    assert schemas["FileFormat"]["enum"] == ["xlsx", "csv"]
    batch = schemas["ResultBatchView"]
    assert set(batch["properties"]) == {
        "batch_id",
        "status",
        "period_start",
        "period_end",
        "created_at",
        "expires_at",
        "ready",
        "missing",
        "files",
    }
    assert batch["properties"]["period_start"]["pattern"] == kst
    assert batch["properties"]["missing"]["items"] == _ref("ResultType")
    assert set(schemas["ResultBatchFiles"]["properties"]) == {"bin_latest", "bin_hourly"}
    assert set(schemas["ResultBatchListResponse"]["properties"]) == {"batches"}
    upload = schemas["ResultUploadView"]
    assert set(upload["properties"]) == {
        "upload_id",
        "result_type",
        "pin_name",
        "file_name",
        "file_format",
        "uploaded_at",
        "exported_at",
        "row_count",
        "valid",
        "error_count",
        "errors",
        "preview_rows",
        "same_as_active",
    }
    assert set(upload["required"]) == set(upload["properties"])
    assert upload["properties"]["same_as_active"]["anyOf"] == [
        {"type": "boolean"},
        {"type": "null"},
    ]
    assert upload["properties"]["errors"]["items"] == _ref("ResultUploadErrorItem")
    preview = upload["properties"]["preview_rows"]["items"]["additionalProperties"]
    assert preview == {"anyOf": [{"type": "string"}, {"type": "null"}]}
    error_item = schemas["ResultUploadErrorItem"]
    assert set(error_item["properties"]) == {"row", "field", "reason"}
    assert {"type": "null"} in error_item["properties"]["field"]["anyOf"]


def test_apply_and_current_result_schemas(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]

    assert schemas["ApplyOutcome"]["enum"] == ["applied", "already_applied", "superseded"]
    response = schemas["ResultApplyResponse"]
    assert set(response["properties"]) == {"outcome", "batch", "files"}
    assert set(response["required"]) == {"outcome", "batch", "files"}
    assert response["properties"]["outcome"]["$ref"] == _ref("ApplyOutcome")["$ref"]
    assert "already_applied" in response["properties"]["outcome"]["description"]
    assert response["properties"]["batch"] == _ref("ResultBatchView")
    assert response["properties"]["files"]["items"] == _ref("ResultApplyFile")
    assert set(schemas["ResultApplyFile"]["properties"]) == {"result_type", "reused"}

    assert set(schemas["ActiveResultsResponse"]["properties"]) == {"periods"}
    period = schemas["ActiveResultPeriod"]
    assert set(period["properties"]) == {
        "period_start",
        "period_end",
        "applied_at",
        "uploaded_at",
        "files",
    }
    assert period["properties"]["files"]["items"] == _ref("ActiveResultFile")
    assert set(schemas["ActiveResultFile"]["properties"]) == {
        "result_type",
        "pin_name",
        "file_name",
        "file_format",
        "uploaded_at",
        "row_count",
    }


def test_row_search_request_and_items(openapi: dict[str, Any]) -> None:
    schemas = openapi["components"]["schemas"]
    for path in (LATEST_SEARCH, HOURLY_SEARCH):
        body = openapi["paths"][path]["post"]["requestBody"]
        assert body["content"]["application/json"]["schema"] == _ref("ResultRowSearchRequest")

    request = schemas["ResultRowSearchRequest"]
    assert set(request["properties"]) == {"page", "size", "period_start", "zone_id", "bin_id"}
    assert request["required"] == ["period_start"]
    assert request["additionalProperties"] is False
    latest = schemas["BinLatestItem"]
    assert list(latest["properties"]) == [
        "period_start",
        "period_end",
        "zone_id",
        "zone_name",
        "bin_id",
        "bin_name",
        "bin_type",
        "measured_at",
        "last_collected_at",
        "fill_pct",
        "threshold_pct",
        "is_over_threshold",
    ]
    assert latest["properties"]["fill_pct"]["anyOf"] == [{"type": "number"}, {"type": "null"}]
    assert latest["properties"]["threshold_pct"]["type"] == "number"
    assert latest["properties"]["is_over_threshold"]["anyOf"] == [
        {"type": "integer"},
        {"type": "null"},
    ]
    hourly = schemas["BinHourlyItem"]
    assert list(hourly["properties"]) == [
        "period_start",
        "period_end",
        "zone_id",
        "zone_name",
        "bin_id",
        "bin_name",
        "hour_start",
        "measurement_count",
        "over_count",
        "avg_fill_pct",
    ]
    assert hourly["properties"]["measurement_count"]["type"] == "integer"
    assert hourly["properties"]["avg_fill_pct"]["type"] == "number"
    for name in ("Page_BinLatestItem_", "Page_BinHourlyItem_"):
        assert set(schemas[name]["properties"]) == {"items", "total", "page", "size"}


@pytest.mark.parametrize(
    ("code", "status"),
    [
        (ErrorCode.UNSUPPORTED_FILE_TYPE, 400),
        (ErrorCode.FILE_READ_ERROR, 400),
        (ErrorCode.RESULT_SHEET_MISSING, 400),
        (ErrorCode.INVALID_HEADER, 400),
        (ErrorCode.EMPTY_FILE, 400),
        (ErrorCode.INVALID_PERIOD, 400),
        (ErrorCode.PERIOD_MISMATCH, 400),
        (ErrorCode.BATCH_NOT_FOUND, 404),
        (ErrorCode.RATE_LIMITED, 429),
        (ErrorCode.BATCH_NOT_READY, 400),
        (ErrorCode.FILE_TOO_LARGE, 400),
    ],
)
def test_new_error_codes_are_in_catalog(code: ErrorCode, status: int) -> None:
    entry = ERROR_CATALOG[code]

    assert entry.status == status
    assert entry.message
