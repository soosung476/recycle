import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { emptyFormErrors, hasFieldErrors, type FormErrorState } from './formErrors';

/**
 * 폼 입력값·오류·제출 중 상태(R-3).
 * 입력란 오류가 새로 생기면 첫 번째 오류 입력란으로 초점을 옮긴다.
 */
export function useFormValues<F extends string>(initialValues: Record<F, string>) {
  const [values, setValues] = useState<Record<F, string>>(initialValues);
  const [errors, setErrors] = useState<FormErrorState<F>>(emptyFormErrors);
  const [submitting, setSubmitting] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!hasFieldErrors(errors)) return;
    formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  const bind = useCallback(
    (field: F) => ({
      name: field,
      value: values[field],
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const next = event.target.value;
        setValues((current) => ({ ...current, [field]: next }));
      },
    }),
    [values],
  );

  /** 지정한 입력란(비밀번호류)만 빈 값으로 바꾼다. */
  const clear = useCallback((fields: readonly F[]) => {
    setValues((current) => {
      const next = { ...current };
      for (const field of fields) next[field] = '';
      return next;
    });
  }, []);

  return { values, setValues, bind, clear, errors, setErrors, submitting, setSubmitting, formRef };
}
