import { isTransientError } from '../../api/errors';
import type { ApiError } from '../../api/types';
import { REQUEST_FAILED_MESSAGE, type FieldErrors } from '../../components/form/formErrors';
import { RESULTS_MESSAGES } from './resultLabels';

/** 업로드 폼의 입력란 */
export type UploadField = 'result_type' | 'pin_name' | 'file';
export const UPLOAD_FIELDS: readonly UploadField[] = ['result_type', 'pin_name', 'file'];

/** 파일 내용의 기준 기간 오류(row·field가 붙는다). 파일 입력란에 '<row>행 <field>: 문구'로 보인다. */
const PERIOD_ERROR_CODES: ReadonlySet<string> = new Set(['INVALID_PERIOD', 'PERIOD_MISMATCH']);

export interface UploadErrorView {
  fields: FieldErrors<UploadField>;
  /** 입력란에 붙이지 못하는 안내(폼 위) */
  general: string | null;
  /** 넣으려던 묶음이 만료되었거나 없음(대기 목록을 다시 받고 선택을 푼다) */
  batchGone: boolean;
}

/**
 * 업로드 오류를 화면 표시로 바꾼다(R-4).
 * - 파일 수준 400(UNSUPPORTED_FILE_TYPE·FILE_READ_ERROR·RESULT_SHEET_MISSING·INVALID_HEADER·EMPTY_FILE·FILE_TOO_LARGE)과
 *   VALIDATION_ERROR는 서버 `field`의 입력란에 서버 문구로 붙인다.
 * - INVALID_PERIOD·PERIOD_MISMATCH는 파일 입력란에 '<row>행 <field>: 문구'로 보인다.
 * - 404 BATCH_NOT_FOUND는 만료 안내, 429 RATE_LIMITED는 `Retry-After` 초 안내, 네트워크·5xx는 다시 시도 안내다.
 */
export function uploadErrorView(error: ApiError): UploadErrorView {
  const view = (fields: FieldErrors<UploadField>, general: string | null, batchGone = false): UploadErrorView => ({
    fields,
    general,
    batchGone,
  });
  if (isTransientError(error)) return view({}, REQUEST_FAILED_MESSAGE);
  if (error.status === 404 && error.code === 'BATCH_NOT_FOUND') return view({}, RESULTS_MESSAGES.batchNotFound, true);
  if (error.status === 429) {
    return view(
      {},
      error.retry_after !== undefined
        ? RESULTS_MESSAGES.rateLimited(error.retry_after)
        : RESULTS_MESSAGES.rateLimitedGeneric,
    );
  }
  if (PERIOD_ERROR_CODES.has(error.code)) {
    const location = [error.row !== undefined ? `${error.row}행` : null, error.field ?? null].filter(Boolean).join(' ');
    return view({ file: location ? `${location}: ${error.message}` : error.message }, null);
  }
  const field = UPLOAD_FIELDS.find((name) => name === error.field);
  if (field) return view({ [field]: error.message }, null);
  return view({}, error.message);
}
