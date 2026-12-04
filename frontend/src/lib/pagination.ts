import type { PageSize } from '../api/types';

/** 목록 화면에서 고를 수 있는 한 페이지 행 수(U7) */
export const PAGE_SIZE_OPTIONS: readonly PageSize[] = [10, 20, 50];

/** 마지막 쪽 번호(결과가 없어도 1) */
export function lastPageOf(total: number, size: number): number {
  return Math.max(1, Math.ceil(total / size));
}
