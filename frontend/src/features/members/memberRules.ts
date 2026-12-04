/**
 * 관리자 회원 관리 규칙(S5). 화면과 MSW 목 서버가 함께 쓰는 순수 함수다(백엔드 계약과 같다).
 * - 관리 가능 대상: 대상 역할이 요청자 역할보다 낮을 때만 바꾼다(본인·동급·상위 불가).
 *   super_admin → mid_admin·admin·user, mid_admin → admin·user, admin → user
 * - 역할 부여: 새 역할도 요청자보다 낮아야 하고, super_admin은 누구에게도 줄 수 없다(K7).
 * - 검색어: 앞뒤 공백을 뺀 값이 100자(코드 포인트) 이하. 빈 값은 조건 없음(null)이다.
 */
import type { Role } from '../../api/types';
import { stripLikeServer } from '../../lib/strip';
import { characterLength } from '../account/validation';

/** 역할 높이(클수록 높다) */
export const ROLE_LEVELS: Record<Role, number> = {
  super_admin: 3,
  mid_admin: 2,
  admin: 1,
  user: 0,
};

/** 화면에 보이는 역할 순서(높은 역할부터) */
export const ROLE_ORDER: readonly Role[] = ['super_admin', 'mid_admin', 'admin', 'user'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.hasOwn(ROLE_LEVELS, value);
}

/** 요청자가 대상 역할의 회원을 바꿀 수 있는지(대상이 요청자보다 낮음) */
export function canManageRole(requester: Role, target: Role): boolean {
  return ROLE_LEVELS[target] < ROLE_LEVELS[requester];
}

/** 요청자가 줄 수 있는 역할 중 현재 역할이 아닌 것(높은 역할부터). super_admin은 늘 빠진다. */
export function assignableRoles(requester: Role, current: Role): Role[] {
  return ROLE_ORDER.filter(
    (role) => role !== 'super_admin' && role !== current && canManageRole(requester, role),
  );
}

export const MEMBER_KEYWORD_MAX_LENGTH = 100;
export const MEMBER_KEYWORD_TOO_LONG_MESSAGE = `검색어는 ${MEMBER_KEYWORD_MAX_LENGTH}자 이하로 입력해 주세요.`;

export type MemberKeywordCheck = { ok: true; value: string | null } | { ok: false; error: string };

/** 검색어: 앞뒤 공백 제거, 100자(코드 포인트) 이하. 빈 값이면 조건 없음(null)이다. */
export function checkMemberKeyword(raw: string): MemberKeywordCheck {
  const value = stripLikeServer(raw);
  if (characterLength(value) > MEMBER_KEYWORD_MAX_LENGTH) {
    return { ok: false, error: MEMBER_KEYWORD_TOO_LONG_MESSAGE };
  }
  return { ok: true, value: value === '' ? null : value };
}
