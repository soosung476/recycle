import pytest
from fastapi import APIRouter, FastAPI
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.core.pagination import DEFAULT_PAGE_SIZE, MAX_PAGE, MAX_PAGE_SIZE, Page, PageRequest


class Row(BaseModel):
    name: str


class RowListRequest(PageRequest):
    keyword: str | None = None


ROWS = [Row(name=f"bin-{i:03d}") for i in range(45)]
router = APIRouter(prefix="/api/v1/_test")


@router.post("/rows/list", response_model=Page[Row])
def list_rows(body: RowListRequest) -> Page[Row]:
    selected = ROWS[body.offset : body.offset + body.limit]
    return Page.of(selected, total=len(ROWS), request=body)


@pytest.fixture
def test_client(app: FastAPI) -> TestClient:
    app.include_router(router)
    with TestClient(app) as client:
        yield client


def test_page_request_defaults_and_offset() -> None:
    request = PageRequest()
    assert (request.page, request.size, request.offset) == (1, DEFAULT_PAGE_SIZE, 0)
    assert PageRequest(page=3, size=10).offset == 20


def test_list_response_is_wrapped_with_total_page_size(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/rows/list", json={"page": 3, "size": 20})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"items", "total", "page", "size"}
    assert (body["total"], body["page"], body["size"]) == (45, 3, 20)
    assert [item["name"] for item in body["items"]] == [
        "bin-040",
        "bin-041",
        "bin-042",
        "bin-043",
        "bin-044",
    ]


def test_empty_body_uses_defaults(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/rows/list", json={})

    assert response.json()["page"] == 1
    assert response.json()["size"] == DEFAULT_PAGE_SIZE


def test_max_page_size_is_allowed(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/rows/list", json={"size": MAX_PAGE_SIZE})
    assert response.status_code == 200


def test_max_page_is_allowed(test_client: TestClient) -> None:
    response = test_client.post("/api/v1/_test/rows/list", json={"page": MAX_PAGE})

    assert response.status_code == 200
    assert response.json()["items"] == []
    assert PageRequest(page=MAX_PAGE, size=MAX_PAGE_SIZE).offset < 2**31  # DB OFFSET 범위 안


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"page": 0}, "page"),
        ({"page": -1}, "page"),
        ({"size": 0}, "size"),
        ({"size": MAX_PAGE_SIZE + 1}, "size"),
        ({"page": "abc"}, "page"),
        ({"page": MAX_PAGE + 1}, "page"),  # 회귀: 상한이 없어 DB에서 500이 될 수 있던 문제
        ({"page": 10**30}, "page"),
    ],
)
def test_invalid_page_request_is_400_with_field(
    test_client: TestClient, body: dict[str, object], field: str
) -> None:
    response = test_client.post("/api/v1/_test/rows/list", json=body)

    assert response.status_code == 400
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["field"] == field
