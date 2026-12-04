import type { AccountStatus, RegisteredVia, Role } from '../../api/types';
import type { StatusTone } from '../../components/StatusBadge';

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: '최고관리자',
  mid_admin: '중간관리자',
  admin: '일반 관리자',
  user: '사용자',
};

export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  active: '활성',
  inactive: '비활성',
};

export const ACCOUNT_STATUS_TONES: Record<AccountStatus, StatusTone> = {
  active: 'normal',
  inactive: 'warning',
};

export const REGISTERED_VIA_LABELS: Record<RegisteredVia, string> = {
  self: '직접 가입',
  admin: '관리자 등록',
};

/** 계약 밖 값이 오면 원래 값을 그대로 보여 준다(빈칸으로 숨기지 않는다). */
export function labelOf<K extends string>(labels: Record<K, string>, value: string): string {
  return Object.hasOwn(labels, value) ? labels[value as K] : value;
}

export function toneOf<K extends string>(tones: Record<K, StatusTone>, value: string): StatusTone {
  return Object.hasOwn(tones, value) ? tones[value as K] : 'unknown';
}
