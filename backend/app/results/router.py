"""전처리 결과 관리 API(`/api/v1/admin/results`, 메뉴 `admin_results`).

`app.api`가 관리자 3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 각 API는
`require_permission(admin_results, <기능>)`으로 기능 실행권을 매 요청 확인한다. 묶음과 업로드는
요청자 본인 것만 다루고, 다른 관리자의 묶음·업로드는 404다.

- apply: 업로드 `POST /uploads`(multipart), 묶음 취소 `POST /batches/{batch_id}/cancel`
- read: 묶음 보기 `GET /batches/{batch_id}`, 대기 묶음 목록 `GET /batches`
- download: 오류 행 CSV `GET /uploads/{upload_id}/errors.csv`
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Form, Path, Request, Response, status

from app.core.clock import ClockDep
from app.core.config import get_settings
from app.core.db import DbSession
from app.core.errors import ErrorResponse, error_responses
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.results import service
from app.results.schemas import ResultBatchListResponse, ResultBatchView, ResultUploadForm

router = APIRouter(prefix="/results", tags=["admin-results"])

_MENU = MenuKey.ADMIN_RESULTS
CanRead = Annotated[Member, Depends(require_permission(_MENU, Action.READ))]
CanApply = Annotated[Member, Depends(require_permission(_MENU, Action.APPLY))]
CanDownload = Annotated[Member, Depends(require_permission(_MENU, Action.DOWNLOAD))]
BatchIdPath = Annotated[
    uuid.UUID, Path(description="묶음 ID(UUID). 형식이 틀리면 400, 본인의 묶음이 아니면 404")
]
UploadIdPath = Annotated[
    uuid.UUID,
    Path(description="업로드 ID(UUID). 형식이 틀리면 400, 본인 묶음의 업로드가 아니면 404"),
]


def upload_rate_limit_enabled() -> bool:
    """요청 횟수 제한 사용 여부(`UPLOAD_RATE_LIMIT_ENABLED`). 테스트는 이 의존성을 바꿔 끼운다."""
    return get_settings().upload_rate_limit_enabled


RateLimitEnabled = Annotated[bool, Depends(upload_rate_limit_enabled)]

_RATE_LIMITED_RESPONSE: dict[str, Any] = {
    "model": ErrorResponse,
    "description": "같은 IP에서 새 묶음을 만드는 업로드가 60초 안에 다시 옴 `RATE_LIMITED`",
    "headers": {
        "Retry-After": {
            "description": "다시 시도할 때까지 남은 초",
            "schema": {"type": "integer"},
        }
    },
}


class CsvResponse(Response):
    media_type = "text/csv"  # Starlette가 `; charset=utf-8`을 붙인다


@router.post(
    "/uploads",
    status_code=status.HTTP_201_CREATED,
    response_model=ResultBatchView,
    summary="결과 파일 업로드(검사·미리보기, 대기 묶음에 임시 저장)",
    description=(
        "`batch_id`가 없으면 파일에서 읽은 기준 기간으로 새 묶음을 만들고, "
        "있으면 본인의 대기 묶음의 같은 결과 종류 칸에 넣는다(이미 있으면 교체). "
        "행 오류가 있어도 저장하고 `valid: false`다. "
        "파일 수준 오류(`UNSUPPORTED_FILE_TYPE`·`FILE_READ_ERROR`·`RESULT_SHEET_MISSING`·"
        "`INVALID_HEADER`·`EMPTY_FILE`, field file), 기간 오류(`INVALID_PERIOD`·`PERIOD_MISMATCH`, "
        "row·field)는 400이고 아무것도 저장하지 않는다."
    ),
    responses={**error_responses(400, 401, 403, 404, 409), 429: _RATE_LIMITED_RESPONSE},
)
def upload_result_file(
    form: Annotated[ResultUploadForm, Form(media_type="multipart/form-data")],
    member: CanApply,
    request: Request,
    db: DbSession,
    clock: ClockDep,
    rate_limit_enabled: RateLimitEnabled,
) -> ResultBatchView:
    upload = service.UploadRequest(
        result_type=form.result_type,
        pin_name=form.pin_name,
        file_name=form.file.filename or "",
        content=form.file.file.read(),
        batch_id=form.batch_id,
    )
    return service.upload_result(
        db,
        member,
        upload,
        client_ip=request.client.host if request.client else None,
        rate_limit_enabled=rate_limit_enabled,
        now=clock(),
    )


@router.get(
    "/batches",
    response_model=ResultBatchListResponse,
    summary="내 대기 묶음 목록(만료 전 대기 묶음, 생성 최신순)",
    responses=error_responses(401, 403),
)
def list_batches(member: CanRead, db: DbSession, clock: ClockDep) -> ResultBatchListResponse:
    return service.list_batches(db, member, clock())


@router.get(
    "/batches/{batch_id}",
    response_model=ResultBatchView,
    summary="묶음 보기(기간·칸별 검사 결과·오류 처음 100건·미리보기 10행)",
    description="본인의 대기 묶음과 취소한 묶음을 본다. 만료되었거나 다른 관리자의 묶음은 404.",
    responses=error_responses(400, 401, 403, 404),
)
def read_batch(
    batch_id: BatchIdPath, member: CanRead, db: DbSession, clock: ClockDep
) -> ResultBatchView:
    return service.get_batch(db, member, batch_id, clock())


@router.post(
    "/batches/{batch_id}/cancel",
    response_model=ResultBatchView,
    summary="묶음 취소(파일 내용 삭제, 이후 업로드·취소는 404)",
    responses=error_responses(400, 401, 403, 404, 409),
)
def cancel_batch(
    batch_id: BatchIdPath, member: CanApply, db: DbSession, clock: ClockDep
) -> ResultBatchView:
    return service.cancel_batch(db, member, batch_id, clock())


@router.get(
    "/uploads/{upload_id}/errors.csv",
    # 매체 형식이 없는 응답 클래스: 성공(200)은 아래 text/csv 선언만, 오류는 application/json으로
    # 문서화된다(실제 응답은 CsvResponse·오류 처리기가 정함).
    response_class=Response,
    summary="오류 행 CSV 다운로드(UTF-8 BOM, 헤더 row,field,reason,value, 모든 오류)",
    responses={
        200: {
            "description": "오류 행 CSV(첨부 파일). 오류가 없으면 헤더만 있다",
            "content": {"text/csv": {"schema": {"type": "string"}}},
        },
        **error_responses(400, 401, 403, 404),
    },
)
def download_error_csv(upload_id: UploadIdPath, member: CanDownload, db: DbSession) -> Response:
    exported = service.error_csv(db, member, upload_id)
    return CsvResponse(
        content=exported.content,
        headers={"Content-Disposition": f'attachment; filename="{exported.file_name}"'},
    )
