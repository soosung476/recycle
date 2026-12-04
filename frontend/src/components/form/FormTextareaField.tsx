import type { ReactNode, Ref, TextareaHTMLAttributes } from 'react';

type NativeTextareaProps = Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'id' | 'aria-invalid' | 'aria-describedby' | 'required'
>;

interface FormTextareaFieldProps extends NativeTextareaProps {
  id: string;
  label: string;
  /** '(필수)'·'(선택)'을 레이블에 글자로 붙인다. 생략하면 붙이지 않는다. */
  requirement?: 'required' | 'optional';
  /** 입력란 아래 작은 안내(글자 수 등). aria-describedby로 연결한다. */
  hint?: ReactNode;
  /** 입력란 아래 오류 문구. 있으면 aria-invalid와 aria-describedby로 입력과 연결한다. */
  error?: string;
  /** 오류 뒤 초점을 옮길 때 쓴다. */
  ref?: Ref<HTMLTextAreaElement>;
}

const REQUIREMENT_LABEL = { required: '필수', optional: '선택' } as const;

/** 레이블 + 여러 줄 입력 + 안내 + 오류. FormField와 같은 구조·접근성 연결을 쓴다(R-3). */
export function FormTextareaField({
  id,
  label,
  requirement,
  hint,
  error,
  ref,
  ...textareaProps
}: FormTextareaFieldProps) {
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
      <textarea
        id={id}
        ref={ref}
        required={requirement === 'required'}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...textareaProps}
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
