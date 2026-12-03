/**
 * 폼 공통 오류 처리(R-3).
 * - 서버 오류에 `field`가 있고 화면에 그 입력란이 있으면 입력란에 서버 message를 붙인다(F5).
 * - `field`가 없으면 폼 위 안내(role="alert")로 보여 준다.
 * - 네트워크 실패·5xx는 입력란 오류가 아니라 다시 시도 안내로 보여 준다.
 */
import { isTransientError } from '../../api/errors';
import type { ApiError } from '../../api/types';

export const FORM_ERROR_SUMMARY = '입력값을 확인해 주세요.';
export const REQUEST_FAILED_MESSAGE = '요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.';

export type FieldErrors<F extends string> = Partial<Record<F, string>>;

export interface FormErrorState<F extends string> {
  fields: FieldErrors<F>;
  /** 입력란에 붙이지 못하는 오류(폼 위 안내) */
  general: string | null;
}

export function emptyFormErrors<F extends string>(): FormErrorState<F> {
  return { fields: {}, general: null };
}

export function hasFieldErrors<F extends string>(errors: FormErrorState<F>): boolean {
  return Object.keys(errors.fields).length > 0;
}

export function clientFormErrors<F extends string>(fields: FieldErrors<F>): FormErrorState<F> {
  return { fields, general: null };
}

/** 서버(또는 네트워크) 오류를 화면 오류 상태로 바꾼다. */
export function serverFormErrors<F extends string>(
  error: ApiError,
  formFields: readonly F[],
): FormErrorState<F> {
  if (isTransientError(error)) return { fields: {}, general: REQUEST_FAILED_MESSAGE };
  const field = formFields.find((name) => name === error.field);
  if (field) return { fields: { [field]: error.message } as FieldErrors<F>, general: null };
  return { fields: {}, general: error.message };
}
