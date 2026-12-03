import type { ReactNode, SelectHTMLAttributes } from 'react';

type NativeSelectProps = Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  'id' | 'aria-invalid' | 'aria-describedby' | 'required' | 'children'
>;

interface FormSelectFieldProps extends NativeSelectProps {
  id: string;
  label: string;
  /** 입력란 아래 작은 안내 문구 */
  hint?: string;
  /** 입력란 아래 오류 문구. 있으면 aria-invalid와 aria-describedby로 선택 상자와 연결한다. */
  error?: string;
  children: ReactNode;
}

/** 레이블 + 선택 상자 + 안내 + 오류. FormField와 같은 구조·접근성 연결을 쓴다(R-3). */
export function FormSelectField({ id, label, hint, error, children, ...selectProps }: FormSelectFieldProps) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');

  return (
    <div className={error ? 'form-field form-field--invalid' : 'form-field'}>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...selectProps}
      >
        {children}
      </select>
      {hint && (
        <p id={hintId} className="form-field__hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="form-field__error">
          {error}
        </p>
      )}
    </div>
  );
}
