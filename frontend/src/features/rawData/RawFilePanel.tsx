import { skipToken } from '@reduxjs/toolkit/query';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type {
  ApiError,
  PageResponse,
  PageSize,
  RawBinSearchRequest,
  RawCollectionSearchRequest,
  RawDataFile,
  RawKind,
  RawMeasurementSearchRequest,
} from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormAlert } from '../../components/form/FormAlert';
import { FormField } from '../../components/form/FormField';
import { clientFormErrors, emptyFormErrors, type FieldErrors, type FormErrorState } from '../../components/form/formErrors';
import { ListPagination } from '../../components/ListPagination';
import { formatCount } from '../dashboard/format';
import { useSearchRawBinsQuery, useSearchRawCollectionsQuery, useSearchRawMeasurementsQuery } from './rawDataApi';
import {
  buildRawConditions,
  RAW_CONDITIONS,
  rawFieldOf,
  sameConditions,
  type RawConditions,
  type RawFormValues,
  type RawTabState,
} from './rawDataConditions';
import { RAW_DATA_MESSAGES, RAW_FALLBACK_HEADERS, RAW_KIND_LABELS, RAW_SORT_NOTES, RAW_SOURCE_COLUMNS } from './rawDataLabels';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;
const NUMERIC_COLUMNS: ReadonlySet<string> = new Set(['threshold_pct', 'fill_pct', 'source_row']);
const TIME_COLUMNS: ReadonlySet<string> = new Set(['measured_at', 'collected_at', 'loaded_at']);

type RawRow = Readonly<Record<string, unknown>>;

interface FilesQuery {
  currentData?: { files: RawDataFile[] };
  data?: { files: RawDataFile[] };
  isFetching: boolean;
  isError: boolean;
  refetch: () => unknown;
}

interface SearchQuery {
  list: PageResponse<RawRow> | undefined;
  isFetching: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => void;
}

/** 조건으로 고칠 수 있는 오류(400)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function conditionError(error: unknown): ApiError | null {
  if (!error) return null;
  const apiError = toApiError(error);
  return !isTransientError(apiError) && apiError.status === 400 ? apiError : null;
}

/** 선택한 파일 종류의 검색만 보낸다(나머지는 skipToken). 훅 순서는 늘 같다. */
function useRawSearch(kind: RawKind, args: Record<string, string | number>): SearchQuery {
  const bins = useSearchRawBinsQuery(kind === 'master' ? (args as unknown as RawBinSearchRequest) : skipToken, QUERY_OPTIONS);
  const measurements = useSearchRawMeasurementsQuery(
    kind === 'measurements' ? (args as unknown as RawMeasurementSearchRequest) : skipToken,
    QUERY_OPTIONS,
  );
  const collections = useSearchRawCollectionsQuery(
    kind === 'collections' ? (args as unknown as RawCollectionSearchRequest) : skipToken,
    QUERY_OPTIONS,
  );
  const query = kind === 'master' ? bins : kind === 'measurements' ? measurements : collections;
  const list = query.currentData ?? (query.isFetching ? query.data : undefined);
  return {
    list: list as unknown as PageResponse<RawRow> | undefined,
    isFetching: query.isFetching,
    isError: query.isError,
    error: query.error,
    refetch: () => void query.refetch(),
  };
}

/* ───── 파일 정보 ───── */

function LoadHistory({ file }: { file: RawDataFile }) {
  if (file.loads.length === 0) return <p className="dashboard-notice">{RAW_DATA_MESSAGES.loadsEmpty}</p>;
  return (
    <details className="chart-table">
      <summary>
        {RAW_DATA_MESSAGES.loadsSummary} ({formatCount(file.loads.length)}건, 최신순)
      </summary>
      <div className="table-scroll">
        <table className="data-table">
          <caption className="visually-hidden">{RAW_DATA_MESSAGES.loadsSummary}</caption>
          <thead>
            <tr>
              <th scope="col">파일명</th>
              <th scope="col">적재 시각</th>
              <th scope="col">전체 행</th>
              <th scope="col">적재</th>
              <th scope="col">중복 건너뜀</th>
              <th scope="col">충돌(기존 행 유지)</th>
              <th scope="col">오류</th>
            </tr>
          </thead>
          <tbody>
            {file.loads.map((load) => (
              <tr key={load.id}>
                <td>{load.file_name}</td>
                <td className="time">{load.loaded_at}</td>
                <td className="num">{formatCount(load.total_rows)}</td>
                <td className="num">{formatCount(load.inserted)}</td>
                <td className="num">{formatCount(load.duplicates)}</td>
                <td className="num">{formatCount(load.conflicts)}</td>
                <td className="num">{formatCount(load.errors)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function FileInfoCard({ kind, files }: { kind: RawKind; files: FilesQuery }) {
  const titleId = useId();
  const data = files.currentData ?? (files.isFetching ? files.data : undefined);
  const file = data?.files.find((item) => item.kind === kind);
  let body: ReactNode;
  if (file) {
    const notLoaded = file.last_loaded_at === null;
    body = (
      <>
        {notLoaded && <p className="dashboard-notice">{RAW_DATA_MESSAGES.notLoadedNotice}</p>}
        <dl className="definition-grid">
          <dt>테이블</dt>
          <dd>{file.table}</dd>
          <dt>원본 행 수</dt>
          <dd className="num">{formatCount(file.row_count)}</dd>
          <dt>마지막 적재 시각</dt>
          <dd>{file.last_loaded_at ?? RAW_DATA_MESSAGES.notLoaded}</dd>
          <dt>CSV 헤더</dt>
          <dd>{file.headers.join(', ')}</dd>
        </dl>
        <LoadHistory file={file} />
      </>
    );
  } else if (files.isError) {
    body = <ErrorNotice onRetry={() => void files.refetch()} retrying={files.isFetching} />;
  } else {
    body = <DelayedSpinner label={RAW_DATA_MESSAGES.fileInfoLoading} />;
  }
  return (
    <section className="dashboard-card" aria-labelledby={titleId} aria-busy={files.isFetching}>
      <h2 id={titleId}>{RAW_DATA_MESSAGES.fileInfoTitle}</h2>
      {body}
    </section>
  );
}

/* ───── 조회 조건 ───── */

interface ConditionsCardProps {
  kind: RawKind;
  initialValues: RawFormValues;
  serverError: ApiError | null;
  onApply: (values: RawFormValues, conditions: RawConditions) => void;
  onReset: () => void;
}

function ConditionsCard({ kind, initialValues, serverError, onApply, onReset }: ConditionsCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const def = RAW_CONDITIONS[kind];
  const [values, setValues] = useState<RawFormValues>(initialValues);
  const [clientErrors, setClientErrors] = useState<FieldErrors<string> | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // 화면 검사 오류가 그려진 뒤 첫 오류 입력란으로 초점을 옮긴다.
  useEffect(() => {
    if (clientErrors) formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
  }, [clientErrors]);

  let errors: FormErrorState<string> = emptyFormErrors();
  if (clientErrors) errors = clientFormErrors(clientErrors);
  else if (serverError) {
    const field = rawFieldOf(kind, serverError.field);
    errors = field ? { fields: { [field]: serverError.message }, general: null } : { fields: {}, general: serverError.message };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = buildRawConditions(kind, values);
    if (!result.ok) {
      setClientErrors(result.errors);
      return;
    }
    setClientErrors(null);
    onApply(values, result.conditions);
  }

  function handleReset() {
    setValues({});
    setClientErrors(null);
    onReset();
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>{RAW_DATA_MESSAGES.conditionsTitle}</h2>
      <p className="tab-panel__description">{def.periodNote} 모든 조건은 함께(AND) 적용합니다.</p>
      <FormAlert errors={errors} />
      <form ref={formRef} className="query-form" onSubmit={handleSubmit} noValidate aria-label={`${RAW_KIND_LABELS[kind]} 조회 조건`}>
        {def.fields.map((field) => (
          <FormField
            key={field.name}
            id={`${idPrefix}-${field.name}`}
            label={field.label}
            type={field.input === 'date' ? 'date' : 'text'}
            inputMode={field.input === 'number' ? 'decimal' : undefined}
            maxLength={field.maxLength}
            autoComplete="off"
            value={values[field.name] ?? ''}
            hint={field.hint}
            error={errors.fields[field.name]}
            onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
          />
        ))}
        <div className="query-form__actions">
          <button type="submit" className="button">
            {RAW_DATA_MESSAGES.search}
          </button>
          <button type="button" className="button button--secondary" onClick={handleReset}>
            {RAW_DATA_MESSAGES.reset}
          </button>
        </div>
      </form>
    </section>
  );
}

/* ───── 조회 결과 ───── */

function cellText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function columnClass(column: string): string | undefined {
  if (NUMERIC_COLUMNS.has(column)) return 'num';
  return TIME_COLUMNS.has(column) ? 'time' : undefined;
}

function RawTable({ kind, headers, items }: { kind: RawKind; headers: readonly string[]; items: readonly RawRow[] }) {
  const sourceKeys: readonly string[] = RAW_SOURCE_COLUMNS.map((column) => column.key);
  const dataColumns = headers.filter((header) => !sourceKeys.includes(header));
  const columns = [...dataColumns, ...sourceKeys];
  return (
    <div className="table-scroll">
      <table className="data-table">
        <caption className="visually-hidden">{RAW_KIND_LABELS[kind]} 원본 행</caption>
        <thead>
          <tr>
            {dataColumns.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
            {RAW_SOURCE_COLUMNS.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => (
            <tr key={`${cellText(item.file_name)}-${cellText(item.source_row)}-${index}`}>
              {columns.map((column) => (
                <td key={column} className={columnClass(column)}>
                  {cellText(item[column])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface ResultsCardProps {
  kind: RawKind;
  headers: readonly string[];
  search: SearchQuery;
  pageSize: PageSize;
  onPage: (page: number) => void;
  onPageSize: (size: PageSize) => void;
}

function ResultsCard({ kind, headers, search, pageSize, onPage, onPageSize }: ResultsCardProps) {
  const titleId = useId();
  const { list } = search;
  let body: ReactNode;
  if (list) {
    body = (
      <>
        {list.items.length === 0 ? (
          <p className="dashboard-notice dashboard-notice--block">{RAW_DATA_MESSAGES.resultsEmpty}</p>
        ) : (
          <RawTable kind={kind} headers={headers} items={list.items} />
        )}
        <ListPagination
          total={list.total}
          page={list.page}
          pageSize={list.size}
          unit="행"
          navLabel="원본 행 페이지 이동"
          selectedPageSize={pageSize}
          onPage={onPage}
          onPageSize={onPageSize}
        />
      </>
    );
  } else if (conditionError(search.error)) {
    body = <p className="dashboard-notice">{RAW_DATA_MESSAGES.checkConditions}</p>;
  } else if (search.isError || search.error) {
    // 실패한 뒤 다시 시도하는 동안에도(error가 남아 있음) 안내를 두고 버튼만 잠근다.
    const forbidden = toApiError(search.error).status === 403;
    body = (
      <ErrorNotice
        onRetry={search.refetch}
        retrying={search.isFetching}
        message={forbidden ? RAW_DATA_MESSAGES.forbidden : undefined}
      />
    );
  } else {
    body = <DelayedSpinner label={RAW_DATA_MESSAGES.resultsLoading} />;
  }
  return (
    <section className="dashboard-card" aria-labelledby={titleId} aria-busy={search.isFetching}>
      <h2 id={titleId}>{RAW_DATA_MESSAGES.resultsTitle}</h2>
      <p className="tab-panel__description">{RAW_SORT_NOTES[kind]}</p>
      {body}
    </section>
  );
}

/* ───── 파일 탭 패널 ───── */

interface RawFilePanelProps {
  kind: RawKind;
  files: FilesQuery;
  state: RawTabState;
  onChange: (state: RawTabState) => void;
}

/**
 * 파일 탭 하나(R-3~R-5): 파일 정보·적재 기록, 조회 조건(조회·조건 초기화), 결과 표(CSV 헤더 열 + 출처 + 적재 시각)와 페이지 이동.
 * 조건·쪽·쪽 크기는 상위(RawDataPage)가 탭마다 갖고 있어 탭을 바꿨다가 돌아와도 유지된다.
 */
export function RawFilePanel({ kind, files, state, onChange }: RawFilePanelProps) {
  const args = { ...state.conditions, page: state.page, size: state.size };
  const search = useRawSearch(kind, args);
  const serverError = conditionError(search.error);
  const data = files.currentData ?? files.data;
  const headers = data?.files.find((file) => file.kind === kind)?.headers ?? RAW_FALLBACK_HEADERS[kind];

  function apply(values: RawFormValues, conditions: RawConditions) {
    if (sameConditions(conditions, state.conditions) && state.page === 1) {
      onChange({ ...state, values });
      search.refetch();
      return;
    }
    onChange({ ...state, values, conditions, page: 1 });
  }

  return (
    <>
      <FileInfoCard kind={kind} files={files} />
      <ConditionsCard
        kind={kind}
        initialValues={state.values}
        serverError={serverError}
        onApply={apply}
        onReset={() => apply({}, {})}
      />
      <ResultsCard
        kind={kind}
        headers={headers}
        search={search}
        pageSize={state.size}
        onPage={(page) => onChange({ ...state, page })}
        onPageSize={(size) => onChange({ ...state, size, page: 1 })}
      />
    </>
  );
}
