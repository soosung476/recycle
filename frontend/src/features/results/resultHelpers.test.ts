/**
 * 업로드 오류 표시·오류 행 CSV 파일명(S7 R-4·R-7) 순수 함수.
 */
import { describe, expect, it } from 'vitest';
import { fileNameFromDisposition } from './downloadErrorCsv';
import { errorCsvFileName, notReadyReason } from './resultLabels';
import { uploadErrorView } from './uploadErrors';

describe('uploadErrorView', () => {
  it.each(['UNSUPPORTED_FILE_TYPE', 'FILE_READ_ERROR', 'RESULT_SHEET_MISSING', 'INVALID_HEADER', 'EMPTY_FILE', 'FILE_TOO_LARGE'])(
    '%s(field file)는 파일 입력란에 서버 문구',
    (code) => {
      expect(uploadErrorView({ status: 400, code, message: '서버 문구', field: 'file' })).toEqual({
        fields: { file: '서버 문구' },
        general: null,
        batchGone: false,
      });
    },
  );

  it("INVALID_PERIOD·PERIOD_MISMATCH는 파일 입력란에 '<row>행 <field>: 문구'", () => {
    expect(uploadErrorView({ status: 400, code: 'INVALID_PERIOD', message: '정시여야 합니다.', field: 'period_start', row: 2 }).fields).toEqual({
      file: '2행 period_start: 정시여야 합니다.',
    });
    expect(uploadErrorView({ status: 400, code: 'PERIOD_MISMATCH', message: '기간이 다릅니다.', field: 'period_end', row: 2 }).fields).toEqual({
      file: '2행 period_end: 기간이 다릅니다.',
    });
  });

  it('VALIDATION_ERROR는 field 입력란(pin_name·result_type·file), batch_id는 폼 위 안내', () => {
    expect(uploadErrorView({ status: 400, code: 'VALIDATION_ERROR', message: 'm', field: 'pin_name' }).fields).toEqual({ pin_name: 'm' });
    expect(uploadErrorView({ status: 400, code: 'VALIDATION_ERROR', message: 'm', field: 'result_type' }).fields).toEqual({ result_type: 'm' });
    expect(uploadErrorView({ status: 400, code: 'VALIDATION_ERROR', message: 'm', field: 'batch_id' })).toEqual({
      fields: {},
      general: 'm',
      batchGone: false,
    });
  });

  it('404 BATCH_NOT_FOUND는 만료 안내(batchGone), 429는 Retry-After 초 또는 일반 문구, 네트워크는 다시 시도', () => {
    expect(uploadErrorView({ status: 404, code: 'BATCH_NOT_FOUND', message: 'x' })).toMatchObject({
      batchGone: true,
      general: expect.stringContaining('묶음이 만료되었거나 없습니다'),
    });
    expect(uploadErrorView({ status: 429, code: 'RATE_LIMITED', message: 'x', retry_after: 42 }).general).toBe(
      '42초 뒤에 새 묶음을 올릴 수 있습니다.',
    );
    expect(uploadErrorView({ status: 429, code: 'RATE_LIMITED', message: 'x' }).general).toBe(
      '업로드 요청이 너무 잦습니다. 잠시 뒤에 새 묶음을 올릴 수 있습니다.',
    );
    expect(uploadErrorView({ status: 0, code: 'NETWORK_ERROR', message: 'x' }).general).toBe(
      '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    );
  });
});

describe('오류 행 CSV 파일명', () => {
  it('Content-Disposition의 filename(따옴표 유무·filename* 우선)을 쓰고 없으면 null', () => {
    expect(fileNameFromDisposition('attachment; filename="bin_latest_errors_abc.csv"')).toBe('bin_latest_errors_abc.csv');
    expect(fileNameFromDisposition('attachment; filename=bin_hourly_errors_x.csv')).toBe('bin_hourly_errors_x.csv');
    expect(fileNameFromDisposition("attachment; filename=\"a.csv\"; filename*=UTF-8''%EC%98%A4%EB%A5%98.csv")).toBe('오류.csv');
    expect(fileNameFromDisposition('attachment')).toBeNull();
    expect(fileNameFromDisposition(null)).toBeNull();
  });

  it('응답에 없으면 서버와 같은 규칙으로 만든다', () => {
    expect(errorCsvFileName('bin_hourly', 'u-1')).toBe('bin_hourly_errors_u-1.csv');
  });
});

describe('반영할 수 없는 이유', () => {
  it('빈 칸 종류와 오류가 있는 종류를 함께 안내한다', () => {
    expect(notReadyReason(['bin_hourly'], [])).toBe('반영할 수 없습니다(아직 올리지 않은 종류: 시간대 집계).');
    expect(notReadyReason([], ['bin_latest'])).toBe('반영할 수 없습니다(오류가 있는 종류: 최신 상태).');
    expect(notReadyReason(['bin_hourly'], ['bin_latest'])).toBe(
      '반영할 수 없습니다(아직 올리지 않은 종류: 시간대 집계, 오류가 있는 종류: 최신 상태).',
    );
  });
});
