import { baseQueryWithSession } from '../../api/baseQuery';
import { ADMIN_RESULT_PATHS } from '../../api/config';
import { toApiError } from '../../api/errors';
import type { ApiError, ResultUploadView } from '../../api/types';
import type { AppThunk } from '../../app/store';
import { errorCsvFileName } from './resultLabels';

export type DownloadResult = { ok: true; fileName: string } | { ok: false; error: ApiError };

/**
 * `Content-Disposition`에서 파일명을 꺼낸다(`filename*=UTF-8''…` 우선, 다음 `filename="…"`). 없으면 null.
 */
export function fileNameFromDisposition(header: string | null | undefined): string | null {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // 잘못 인코딩된 값이면 일반 filename을 본다.
    }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/.exec(header);
  const name = (plain?.[1] ?? plain?.[2] ?? '').trim();
  return name === '' ? null : name;
}

function isBlob(value: unknown): value is Blob {
  return typeof value === 'object' && value !== null && typeof (value as Blob).arrayBuffer === 'function';
}

/** Blob을 임시 링크로 저장한다(브라우저 새 창이 아니라 다운로드). */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
  // 저장이 시작된 뒤 임시 주소를 풀어 준다.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * 오류 행 CSV 내려받기(P5): 공통 세션 처리(baseQueryWithSession)로 보내므로 쿠키를 싣고, 401이면 토큰을 갱신한 뒤
 * 한 번 다시 받으며, 403이면 권한·메뉴를 다시 받는다(G7). 응답 본문(BOM·CRLF)은 바꾸지 않고 Blob 그대로 저장한다.
 * Blob은 직렬화할 수 없으므로 RTK Query 캐시가 아니라 이 thunk에서 바로 저장한다.
 */
export function downloadErrorCsv(upload: Pick<ResultUploadView, 'upload_id' | 'result_type'>): AppThunk<Promise<DownloadResult>> {
  return async (dispatch, getState) => {
    const controller = new AbortController();
    const result = await baseQueryWithSession(
      {
        url: ADMIN_RESULT_PATHS.errorsCsv(upload.upload_id),
        // 성공 응답은 Blob 그대로, 오류 응답은 JSON 오류 본문으로 읽는다.
        responseHandler: async (response) => (response.ok ? response.blob() : response.json().catch(() => null)),
      },
      {
        dispatch,
        getState,
        signal: controller.signal,
        abort: (reason?: string) => controller.abort(reason),
        extra: undefined,
        endpoint: 'downloadResultErrorCsv',
        type: 'query',
      },
      {},
    );
    if (result.error) return { ok: false, error: toApiError(result.error) };
    if (!isBlob(result.data)) {
      return { ok: false, error: { status: 0, code: 'INVALID_RESPONSE', message: '서버 응답 형식이 올바르지 않습니다.' } };
    }
    const fileName =
      fileNameFromDisposition(result.meta?.response?.headers.get('Content-Disposition')) ??
      errorCsvFileName(upload.result_type, upload.upload_id);
    saveBlob(result.data, fileName);
    return { ok: true, fileName };
  };
}
