import type { InputHTMLAttributes } from 'react';

type NativeInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'id' | 'aria-invalid' | 'aria-describedby' | 'required'
>;

interface FormFieldProps extends NativeInputProps {
  id: string;
  label: string;
  /** '(필수)'·'(선택)'을 레이블에 글자로 붙인다. 생략하면 붙이지 않는다. */
  requirement?: 'required' | 'optional';
  /** 입력란 아래 작은 안내 문구 */
  hint?: string;
  /** 입력란 아래 오류 문구. 있으면 aria-invalid와 aria-describedby로 입력과 연결한다. */
  error?: string;
}

const REQUIREMENT_LABEL = { required: '필수', optional: '선택' } as const;

/** 레이블 + 입력 + 안내 + 오류를 묶은 입력란(R-3) */
export function FormField({ id, label, requirement, hint, error, ...inputProps }: FormFieldProps) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ');

  return (
    <div className={error ? 'form-field form-field--invalid' : 'form-field'}>
      <label htmlFor={id}>
        {label}
        {requirement && (
          <span className="form-field__requirement"> ({REQUIREMENT_LABEL[requirement]})</span>
        )}
      </label>
      <input
        id={id}
        required={requirement === 'required'}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...inputProps}
      />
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
