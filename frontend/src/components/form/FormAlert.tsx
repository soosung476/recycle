import { FORM_ERROR_SUMMARY, hasFieldErrors, type FormErrorState } from './formErrors';

/**
 * 폼 위 오류 안내(R-3). 입력란에 붙이지 못한 오류가 있으면 그 문구를,
 * 입력란 오류만 있으면 '입력값을 확인해 주세요.' 요약을 보여 준다.
 */
export function FormAlert<F extends string>({ errors }: { errors: FormErrorState<F> }) {
  const message = errors.general ?? (hasFieldErrors(errors) ? FORM_ERROR_SUMMARY : null);
  if (!message) return null;
  return (
    <p role="alert" className="form-alert">
      {message}
    </p>
  );
}
