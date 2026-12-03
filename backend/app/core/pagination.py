"""공통 목록 계약(B3·B4·F3).

- 조회 조건과 페이지는 POST 본문으로 받는다. 화면별 요청 모델은 `PageRequest`를 상속한다.
- 목록 응답은 `Page[T]` = `{items, total, page, size}`로 감싼다. 단건은 그대로 돌려준다.

사용 예:
    class BinListRequest(PageRequest):
        zone: str | None = None

    @router.post("/bins/list", response_model=Page[BinItem])
    def list_bins(req: BinListRequest, db: DbSession) -> Page[BinItem]:
        rows, total = repository.find(db, req.zone, offset=req.offset, limit=req.limit)
        return Page.of(rows, total=total, request=req)
"""

from collections.abc import Sequence

from pydantic import BaseModel, Field

DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100
# 페이지 상한: 너무 큰 값이 DB의 LIMIT/OFFSET 범위를 넘어 500이 되지 않도록 400으로 막는다.
# MAX_PAGE * MAX_PAGE_SIZE = 1천만 행이면 이 앱의 어떤 목록(시간대별 집계 포함)보다 충분히 크다.
MAX_PAGE = 100_000


class PageRequest(BaseModel):
    page: int = Field(default=1, ge=1, le=MAX_PAGE, description="1부터 시작하는 페이지 번호")
    size: int = Field(
        default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE, description="페이지당 건수"
    )

    @property
    def offset(self) -> int:
        return (self.page - 1) * self.size

    @property
    def limit(self) -> int:
        return self.size


class Page[T](BaseModel):
    items: list[T]
    total: int = Field(ge=0, description="조건에 맞는 전체 건수")
    page: int
    size: int

    @classmethod
    def of(cls, items: Sequence[T], *, total: int, request: PageRequest) -> "Page[T]":
        return cls(items=list(items), total=total, page=request.page, size=request.size)
