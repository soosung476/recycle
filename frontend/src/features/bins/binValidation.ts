/**
 * 수거함 목록 검색어·행 수·점검 요청 사유 검사(F5). 화면과 목 서버가 같은 규칙을 쓴다.
 * 글자 수는 앞뒤 공백을 뺀 값의 코드 포인트로 센다(이모지·한글 조합 문자도 1자씩).
 */
import type { BinPageSize } from '../../api/types';
import { PAGE_SIZE_OPTIONS } from '../../lib/pagination';
import { stripLikeServer } from '../../lib/strip';

/** 한 페이지 행 수로 고를 수 있는 값(U7). 목록 화면 공통 값과 같다. */
export const BIN_PAGE_SIZES: readonly BinPageSize[] = PAGE_SIZE_OPTIONS;

export const KEYWORD_MAX_LENGTH = 50;
export const REASON_MAX_LENGTH = 500;

export const BIN_VALIDATION_MESSAGES = {
  keywordTooLong: `검색어는 ${KEYWORD_MAX_LENGTH}자 이하로 입력해 주세요.`,
  reasonRequired: '요청 사유를 입력해 주세요.',
  reasonTooLong: `요청 사유는 ${REASON_MAX_LENGTH}자 이하로 입력해 주세요.`,
} as const;

export type CheckResult = { ok: true; value: string } | { ok: false; error: string };

/** 코드 포인트 수 */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** 검색어: 앞뒤 공백 제거, 50자 이하. 빈 값("")은 조건 없음이다. */
export function checkKeyword(raw: string): CheckResult {
  const value = stripLikeServer(raw);
  if (codePointLength(value) > KEYWORD_MAX_LENGTH) {
    return { ok: false, error: BIN_VALIDATION_MESSAGES.keywordTooLong };
  }
  return { ok: true, value };
}

/** 점검 요청 사유: 앞뒤 공백 제거 후 필수, 500자 이하 */
export function checkInspectionReason(raw: string): CheckResult {
  const value = stripLikeServer(raw);
  if (value === '') return { ok: false, error: BIN_VALIDATION_MESSAGES.reasonRequired };
  if (codePointLength(value) > REASON_MAX_LENGTH) {
    return { ok: false, error: BIN_VALIDATION_MESSAGES.reasonTooLong };
  }
  return { ok: true, value };
}
