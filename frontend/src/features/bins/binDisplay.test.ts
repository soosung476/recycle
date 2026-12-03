import { describe, expect, it } from 'vitest';
import { binLabel, formatExcessPct } from '../dashboard/format';
import {
  BIN_STATUS_LABELS,
  BIN_STATUS_TONES,
  binStatusOf,
  INSPECTION_RESULT_LABELS,
  INSPECTION_STATUS_LABELS,
  isOpenInspectionStatus,
} from './binLabels';
import { checkInspectionReason, checkKeyword, codePointLength } from './binValidation';

describe('수거함 표시 규칙(AC-10)', () => {
  it.each([
    [12.34, '+12.3%p'],
    [-4, '-4.0%p'],
    [0, '0.0%p'],
    [null, '—'],
    [undefined, '—'],
    // 반올림하면 0이 되는 값은 부호 없이 0.0%p
    [0.04, '0.0%p'],
    [-0.04, '0.0%p'],
    [0.05, '+0.1%p'],
    [-30.15, '-30.2%p'],
    [1234.5, '+1,234.5%p'],
  ])('초과 폭 %s → %s', (value, expected) => {
    expect(formatExcessPct(value)).toBe(expected);
  });

  it('수거함 상태 라벨: 초과·정상·미확인(상태별 색 구분 tone 포함)', () => {
    expect([binStatusOf(1), binStatusOf(0), binStatusOf(null)]).toEqual(['over', 'normal', 'unknown']);
    expect(BIN_STATUS_LABELS).toEqual({ over: '초과', normal: '정상', unknown: '미확인' });
    expect(BIN_STATUS_TONES).toEqual({ over: 'warning', normal: 'normal', unknown: 'unknown' });
  });

  it('요청 상태 라벨: received 접수, reviewing 검토 중, done 완료, on_hold 보류', () => {
    expect(INSPECTION_STATUS_LABELS).toEqual({
      received: '접수',
      reviewing: '검토 중',
      done: '완료',
      on_hold: '보류',
    });
    expect(['received', 'reviewing', 'done', 'on_hold'].filter((status) =>
      isOpenInspectionStatus(status as 'received'),
    )).toEqual(['received', 'reviewing']);
  });

  it('처리 결과 라벨: collection_needed 수거 필요, site_check_needed 현장 확인 필요, on_hold 보류 중', () => {
    expect(INSPECTION_RESULT_LABELS).toEqual({
      collection_needed: '수거 필요',
      site_check_needed: '현장 확인 필요',
      on_hold: '보류 중',
    });
  });

  it('수거함 표시 이름은 "이름 (ID)"', () => {
    expect(binLabel({ bin_id: 'B001', bin_name: '시험 수거함' })).toBe('시험 수거함 (B001)');
  });
});

describe('검색어·요청 사유 검사(코드 포인트)', () => {
  it('글자 수는 코드 포인트로 센다', () => {
    expect(codePointLength('😀😀')).toBe(2);
    expect('😀😀'.length).toBe(4);
  });

  it('검색어: 앞뒤 공백 제거, 50자까지 통과, 51자는 오류, 빈 값은 조건 없음', () => {
    expect(checkKeyword('  실습  ')).toEqual({ ok: true, value: '실습' });
    expect(checkKeyword('   ')).toEqual({ ok: true, value: '' });
    expect(checkKeyword(` ${'가'.repeat(50)} `)).toEqual({ ok: true, value: '가'.repeat(50) });
    expect(checkKeyword('a'.repeat(51))).toEqual({ ok: false, error: '검색어는 50자 이하로 입력해 주세요.' });
    expect(checkKeyword('😀'.repeat(50)).ok).toBe(true);
  });

  it('요청 사유: 공백 제거 후 필수, 500자까지 통과, 501자는 오류', () => {
    expect(checkInspectionReason('')).toEqual({ ok: false, error: '요청 사유를 입력해 주세요.' });
    expect(checkInspectionReason(' \n\t ')).toEqual({ ok: false, error: '요청 사유를 입력해 주세요.' });
    expect(checkInspectionReason('  사유  ')).toEqual({ ok: true, value: '사유' });
    expect(checkInspectionReason('😀'.repeat(500)).ok).toBe(true);
    expect(checkInspectionReason('😀'.repeat(501))).toEqual({
      ok: false,
      error: '요청 사유는 500자 이하로 입력해 주세요.',
    });
  });
});
