"""별도 데이터 관리 서비스(명세 5절 '별도 데이터 관리', 7.3절): 파일 목록, 파일별 원본 행 검색.

이 메뉴는 조회만 한다(원본의 화면 등록·수정·삭제는 없음). 원본 적재는 콘솔 명령
(`app.raw_data.loader`)으로 한다.
정렬: master는 bin_id 오름차순, 측정·수거는 시각 내림차순 후 ID 오름차순.
"""

from sqlalchemy.orm import Session

from app.core.pagination import Page
from app.raw_data import repository
from app.raw_data.constants import RAW_FILE_SPECS, RawKind
from app.raw_data.models import RawBin, RawBinCollection, RawBinMeasurement, RawLoadFile
from app.raw_data.repository import at_least, at_most, contains, equals, period
from app.raw_data.schemas import (
    RawBinItem,
    RawBinSearchRequest,
    RawCollectionItem,
    RawCollectionSearchRequest,
    RawDataFile,
    RawDataFilesResponse,
    RawDataLoadItem,
    RawMeasurementItem,
    RawMeasurementSearchRequest,
)


def _load_item(load: RawLoadFile) -> RawDataLoadItem:
    return RawDataLoadItem(
        id=load.id,
        file_name=load.file_name,
        loaded_at=load.loaded_at,
        total_rows=load.total_rows,
        inserted=load.inserted_rows,
        duplicates=load.duplicate_rows,
        conflicts=load.conflict_rows,
        errors=load.error_rows,
    )


def list_files(db: Session) -> RawDataFilesResponse:
    files: list[RawDataFile] = []
    for kind in RawKind:
        spec = RAW_FILE_SPECS[kind]
        loads = repository.list_loads(db, kind)
        files.append(
            RawDataFile(
                kind=kind,
                table=spec.table,
                headers=list(spec.headers),
                row_count=repository.count_rows(db, kind),
                last_loaded_at=loads[0].loaded_at if loads else None,
                loads=[_load_item(load) for load in loads],
            )
        )
    return RawDataFilesResponse(files=files)


def search_bins(db: Session, request: RawBinSearchRequest) -> Page[RawBinItem]:
    conditions = [
        *period(RawBin.loaded_at, request.loaded_from, request.loaded_to),
        *equals(RawBin.bin_id, request.bin_id),
        *contains(RawBin.bin_name, request.bin_name),
        *equals(RawBin.zone_id, request.zone_id),
        *contains(RawBin.zone_name, request.zone_name),
        *equals(RawBin.bin_type, request.bin_type),
        *at_least(RawBin.threshold_pct, request.threshold_min),
        *at_most(RawBin.threshold_pct, request.threshold_max),
    ]
    result = repository.search(
        db,
        RawBin,
        conditions,
        [RawBin.bin_id.asc()],
        offset=request.offset,
        limit=request.limit,
    )
    names = repository.file_names(db, {row.load_file_id for row in result.rows})
    items = [
        RawBinItem(
            bin_id=row.bin_id,
            bin_name=row.bin_name,
            zone_id=row.zone_id,
            zone_name=row.zone_name,
            bin_type=row.bin_type,
            threshold_pct=float(row.threshold_pct),
            file_name=names[row.load_file_id],
            source_row=row.source_row,
            loaded_at=row.loaded_at,
        )
        for row in result.rows
    ]
    return Page[RawBinItem].of(items, total=result.total, request=request)


def search_measurements(
    db: Session, request: RawMeasurementSearchRequest
) -> Page[RawMeasurementItem]:
    model = RawBinMeasurement
    conditions = [
        *period(model.measured_at, request.measured_from, request.measured_to),
        *equals(model.measurement_id, request.measurement_id),
        *equals(model.bin_id, request.bin_id),
        *at_least(model.fill_pct, request.fill_min),
        *at_most(model.fill_pct, request.fill_max),
    ]
    result = repository.search(
        db,
        model,
        conditions,
        [model.measured_at.desc(), model.measurement_id.asc()],
        offset=request.offset,
        limit=request.limit,
    )
    names = repository.file_names(db, {row.load_file_id for row in result.rows})
    items = [
        RawMeasurementItem(
            measurement_id=row.measurement_id,
            bin_id=row.bin_id,
            measured_at=row.measured_at,
            fill_pct=float(row.fill_pct),
            file_name=names[row.load_file_id],
            source_row=row.source_row,
            loaded_at=row.loaded_at,
        )
        for row in result.rows
    ]
    return Page[RawMeasurementItem].of(items, total=result.total, request=request)


def search_collections(db: Session, request: RawCollectionSearchRequest) -> Page[RawCollectionItem]:
    model = RawBinCollection
    conditions = [
        *period(model.collected_at, request.collected_from, request.collected_to),
        *equals(model.collection_id, request.collection_id),
        *equals(model.bin_id, request.bin_id),
    ]
    result = repository.search(
        db,
        model,
        conditions,
        [model.collected_at.desc(), model.collection_id.asc()],
        offset=request.offset,
        limit=request.limit,
    )
    names = repository.file_names(db, {row.load_file_id for row in result.rows})
    items = [
        RawCollectionItem(
            collection_id=row.collection_id,
            bin_id=row.bin_id,
            collected_at=row.collected_at,
            file_name=names[row.load_file_id],
            source_row=row.source_row,
            loaded_at=row.loaded_at,
        )
        for row in result.rows
    ]
    return Page[RawCollectionItem].of(items, total=result.total, request=request)
