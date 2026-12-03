"""전처리 결과 관리 API(`/api/v1/admin/results`, 메뉴 `admin_results`).

`app.api`가 관리자 3역할 전용 라우터(`require_admin_role`, `USER`는 403) 아래에 붙인다. 각 API는
`require_permission(admin_results, <기능>)`으로 기능 실행권을 매 요청 확인한다. 묶음과 업로드는
요청자 본인 것만 다루고, 다른 관리자의 묶음·업로드는 404다.

- apply: 업로드 `POST /uploads`(multipart), 묶음 취소 `POST /batches/{batch_id}/cancel`,
  묶음 반영 `POST /batches/{batch_id}/apply`
- read: 묶음 보기 `GET /batches/{batch_id}`, 대기 묶음 목록 `GET /batches`, 현재 결과 `GET /active`,
  반영된 행 검색 `POST /bin-latest/search`·`POST /bin-hourly/search`
- download: 오류 행 CSV `GET /uploads/{upload_id}/errors.csv`
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Form, Path, Request, Response, status

from app.core.clock import ClockDep
from app.core.config import get_settings
from app.core.db import DbSession
from app.core.errors import ErrorResponse, error_responses
from app.core.pagination import Page
from app.members.models import Member
from app.permissions.catalog import Action, MenuKey
from app.permissions.dependencies import require_permission
from app.results import apply, current, service
from app.results.schemas import (
    ActiveResultsResponse,
    BinHourlyItem,
    BinLatestItem,
    ResultApplyResponse,
    ResultBatchListResponse,
    ResultBatchView,
    ResultRowSearchRequest,
    ResultUploadForm,
)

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
        "`INVALID_HEADER`·`EMPTY_FILE`·`FILE_TOO_LARGE`, field file), 기간 오류(`INVALID_PERIOD`·"
        "`PERIOD_MISMATCH`, row·field)는 400이고 아무것도 저장하지 않는다. "
        "`FILE_TOO_LARGE`는 저장 문장이 DB `max_allowed_packet`을 넘을 때다(크기 상한은 없음)."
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
    description=(
        "본인의 묶음(대기·취소·반영·superseded)을 만료 시각 전까지 본다. "
        "만료 시각이 지났거나 다른 관리자의 묶음은 404."
    ),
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


@router.post(
    "/batches/{batch_id}/apply",
    response_model=ResultApplyResponse,
    summary="묶음 반영(같은 기간의 두 집계와 현재 파일 정보를 한 트랜잭션으로 교체)",
    description=(
        "본인의 만료 전 대기 묶음만(아니면 404 `BATCH_NOT_FOUND`). 두 칸이 모두 차 있고 유효하지 "
        "않거나, 저장된 두 파일을 다시 검사해 오류가 생기면 400 `BATCH_NOT_READY`이고 아무것도 "
        "바꾸지 않는다. 결과 종류별로 정규화 내용이 현재 파일과 같으면 집계 행을 재사용한다"
        "(두 종류 모두면 outcome `already_applied`). 같은 기간에 순서 키(두 번째 유효 파일의 "
        "업로드 시각, 업로드 ID)가 더 큰 묶음이 이미 반영되어 있으면 현재 결과를 바꾸지 않고 "
        "outcome `superseded`다. 반영 뒤 밀려난 이전 파일의 내용을 지운다(실패하면 주기 작업이 "
        "다시 지움). 동시 반영이 끝내 충돌하면 409 `CONCURRENT_UPDATE`(다시 시도)."
    ),
    responses=error_responses(400, 401, 403, 404, 409),
)
def apply_batch(
    batch_id: BatchIdPath, member: CanApply, db: DbSession, clock: ClockDep
) -> ResultApplyResponse:
    return apply.apply_batch(db, member, batch_id, clock())


@router.get(
    "/active",
    response_model=ActiveResultsResponse,
    summary="현재 결과(기간별 현재 파일 두 개의 이름·업로드 시각, 시작 최신순)",
    description="이전 업로드는 보여 주지 않는다(목록·파일 열기·다운로드 없음).",
    responses=error_responses(401, 403),
)
def read_active_results(member: CanRead, db: DbSession) -> ActiveResultsResponse:
    return current.active_results(db)


_ROW_SEARCH_DESCRIPTION = (
    "`period_start`(KST, 정시) 기간의 반영된 행. 형식 위반은 400 `INVALID_DATETIME`, 정시가 "
    "아니면 400 `VALIDATION_ERROR`(field period_start). zone_id·bin_id는 정확히 일치. "
    "현재 결과가 없는 기간은 빈 목록. 수치는 JSON 수, 미확인 값은 null."
)


@router.post(
    "/bin-latest/search",
    response_model=Page[BinLatestItem],
    summary="반영된 최신 상태 행 검색(zone_id -> bin_id 순)",
    description=_ROW_SEARCH_DESCRIPTION,
    responses=error_responses(400, 401, 403),
)
def search_bin_latest(
    body: ResultRowSearchRequest, member: CanRead, db: DbSession
) -> Page[BinLatestItem]:
    return current.search_bin_latest(db, body)


@router.post(
    "/bin-hourly/search",
    response_model=Page[BinHourlyItem],
    summary="반영된 시간대 집계 행 검색(zone_id -> bin_id -> hour_start 순)",
    description=_ROW_SEARCH_DESCRIPTION,
    responses=error_responses(400, 401, 403),
)
def search_bin_hourly(
    body: ResultRowSearchRequest, member: CanRead, db: DbSession
) -> Page[BinHourlyItem]:
    return current.search_bin_hourly(db, body)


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
