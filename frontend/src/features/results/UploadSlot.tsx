import { useId, useState } from 'react';
import type { ApiError, ResultType, ResultUploadView } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { StatusBadge } from '../../components/StatusBadge';
import { formatCount } from '../dashboard/format';
import { downloadErrorCsv } from './downloadErrorCsv';
import {
  FILE_FORMAT_LABELS,
  NONE,
  RESULT_HEADERS,
  RESULT_TYPE_LABELS,
  RESULTS_MESSAGES,
  SHOWN_ERROR_LIMIT,
  UNKNOWN,
  UNKNOWN_COLUMNS,
} from './resultLabels';

/** 미리보기 열: 결과 헤더 순서, 그 밖의 키는 뒤에 */
function previewColumns(resultType: ResultType, rows: readonly Record<string, string | null>[]): string[] {
  const headers = [...RESULT_HEADERS[resultType]];
  for (const row of rows) {
    for (const key of Object.keys(row)) if (!headers.includes(key)) headers.push(key);
  }
  return headers;
}

/** 미리보기 칸 값: null은 빈칸·0이 아니라 '미확인'(최신 상태의 미확인 열) 또는 '-' */
function previewCell(resultType: ResultType, column: string, value: string | null | undefined): string {
  if (value !== null && value !== undefined) return value;
  return resultType === 'bin_latest' && UNKNOWN_COLUMNS.has(column) ? UNKNOWN : NONE;
}

function downloadErrorMessage(error: ApiError): string {
  if (error.status === 403) return RESULTS_MESSAGES.downloadForbidden;
  if (error.status === 404) return RESULTS_MESSAGES.downloadNotFound;
  return RESULTS_MESSAGES.downloadFailed;
}

/** 오류 행 CSV 내려받기 버튼(P5). 받는 중에는 잠그고, 실패하면 버튼 옆에 안내한다. */
function ErrorCsvButton({ upload }: { upload: ResultUploadView }) {
  const dispatch = useAppDispatch();
  const messageId = useId();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function handleClick() {
    setBusy(true);
    setFailure(null);
    const result = await dispatch(downloadErrorCsv(upload));
    setBusy(false);
    if (!result.ok) setFailure(downloadErrorMessage(result.error));
  }

  return (
    <div className="result-slot__download">
      <button
        type="button"
        className="button button--secondary button--small"
        onClick={() => void handleClick()}
        disabled={busy}
        aria-describedby={failure ? messageId : undefined}
      >
        {busy ? '오류 행 CSV 받는 중…' : '오류 행 CSV 내려받기'}
      </button>
      {failure && (
        <p id={messageId} role="alert" className="result-slot__download-error">
          {failure}
        </p>
      )}
    </div>
  );
}

interface UploadSlotProps {
  resultType: ResultType;
  upload: ResultUploadView | null;
  /** 오류 행 CSV 내려받기 실행권(admin_results download) */
  canDownload: boolean;
}

/**
 * 묶음의 칸 하나(R-5): 파일 정보·검사 결과(유효/오류 n건)·현재 결과와 같은지·오류 표(처음 100건)·미리보기(앞 10행).
 * 비어 있으면 '아직 올리지 않음'.
 */
export function UploadSlot({ resultType, upload, canDownload }: UploadSlotProps) {
  const titleId = useId();
  const label = RESULT_TYPE_LABELS[resultType];

  let body;
  if (!upload) {
    body = <p className="dashboard-notice">{RESULTS_MESSAGES.slotEmpty}</p>;
  } else {
    const columns = previewColumns(resultType, upload.preview_rows);
    const truncated = upload.error_count > SHOWN_ERROR_LIMIT;
    body = (
      <>
        <dl className="definition-grid">
          <dt>파일명</dt>
          <dd>{upload.file_name}</dd>
          <dt>형식</dt>
          <dd>{FILE_FORMAT_LABELS[upload.file_format] ?? upload.file_format}</dd>
          <dt>출력 Pin</dt>
          <dd>{upload.pin_name}</dd>
          <dt>업로드 시각</dt>
          <dd className="time">{upload.uploaded_at}</dd>
          <dt>내보내기 시각</dt>
          <dd className="time">{upload.exported_at ?? NONE}</dd>
          <dt>전체 행 수</dt>
          <dd>{formatCount(upload.row_count)}행</dd>
          <dt>검사 결과</dt>
          <dd>
            {upload.valid ? (
              <StatusBadge tone="normal" label="유효" />
            ) : (
              <StatusBadge tone="warning" label={`오류 ${formatCount(upload.error_count)}건`} />
            )}
          </dd>
        </dl>
        {upload.same_as_active === true && <p className="form-notice">{RESULTS_MESSAGES.sameAsActive}</p>}
        {upload.error_count > 0 && canDownload && <ErrorCsvButton upload={upload} />}
        {upload.errors.length > 0 && (
          <>
            {truncated && <p className="dashboard-notice">{RESULTS_MESSAGES.errorsTruncated}</p>}
            <div className="table-scroll result-slot__errors">
              <table className="data-table">
                <caption>{label} 오류 행</caption>
                <thead>
                  <tr>
                    <th scope="col">행</th>
                    <th scope="col">열</th>
                    <th scope="col">사유</th>
                  </tr>
                </thead>
                <tbody>
                  {upload.errors.slice(0, SHOWN_ERROR_LIMIT).map((error, index) => (
                    <tr key={`${error.row}-${error.field ?? ''}-${index}`}>
                      <td className="num">{error.row}</td>
                      <td>{error.field ?? '열 개수'}</td>
                      <td>{error.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {upload.preview_rows.length > 0 && (
          <div className="table-scroll">
            <table className="data-table result-preview">
              <caption>{label} 미리보기(앞 {upload.preview_rows.length}행)</caption>
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {upload.preview_rows.map((row, index) => (
                  <tr key={index}>
                    {columns.map((column) => (
                      <td key={column}>{previewCell(resultType, column, row[column])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </>
    );
  }

  return (
    <section className="result-slot" aria-labelledby={titleId}>
      <h4 id={titleId}>{label} 칸</h4>
      {body}
    </section>
  );
}
