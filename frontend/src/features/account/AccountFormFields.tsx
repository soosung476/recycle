import type { ChangeEvent } from 'react';
import { FormField } from '../../components/form/FormField';
import type { FieldErrors } from '../../components/form/formErrors';
import { PROFILE_HINTS, SIGNUP_HINTS } from './accountFields';
import type { ProfileField, SignupField } from './validation';

interface BoundInput {
  name: string;
  value: string;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

interface AccountFieldsProps<F extends string> {
  /** 항목 → 입력란 id */
  fieldId: (field: F) => string;
  /** useFormValues의 bind */
  bind: (field: F) => BoundInput;
  errors: FieldErrors<F>;
  /**
   * 누구의 정보를 입력하는지. 'self'(기본)는 회원 가입·내 정보처럼 본인 계정이고, 'other'는 관리자가 다른 회원을
   * 등록·수정하는 폼이다. 'other'면 브라우저가 관리자 본인 값을 자동 완성하지 않도록 아이디·표시 이름·이메일·휴대전화의
   * autocomplete를 끈다(비밀번호류는 언제나 new-password).
   */
  subject?: 'self' | 'other';
}

/** 본인 계정 입력란의 autocomplete 값. 다른 회원을 입력하는 폼이면 off다. */
function identityAutoComplete(subject: 'self' | 'other', token: string): string {
  return subject === 'other' ? 'off' : token;
}

/**
 * 가입 입력란 6개(아이디·표시 이름·이메일·휴대전화·비밀번호·비밀번호 확인). 회원 가입(S2)과 관리자 회원 등록(S5)이 쓴다.
 * 관리자 등록은 비밀번호 레이블을 '초기 비밀번호'로 바꾸고 subject='other'를 넘긴다.
 */
export function SignupFormFields({
  fieldId,
  bind,
  errors,
  subject = 'self',
  passwordLabel = '비밀번호',
}: AccountFieldsProps<SignupField> & { passwordLabel?: string }) {
  return (
    <>
      <FormField
        id={fieldId('login_id')}
        label="아이디"
        requirement="required"
        hint={SIGNUP_HINTS.login_id}
        error={errors.login_id}
        autoComplete={identityAutoComplete(subject, 'username')}
        autoCapitalize="none"
        spellCheck={false}
        {...bind('login_id')}
      />
      <FormField
        id={fieldId('display_name')}
        label="표시 이름"
        requirement="required"
        hint={SIGNUP_HINTS.display_name}
        error={errors.display_name}
        autoComplete={identityAutoComplete(subject, 'nickname')}
        {...bind('display_name')}
      />
      <FormField
        id={fieldId('email')}
        label="이메일"
        requirement="required"
        hint={SIGNUP_HINTS.email}
        error={errors.email}
        inputMode="email"
        autoComplete={identityAutoComplete(subject, 'email')}
        autoCapitalize="none"
        spellCheck={false}
        {...bind('email')}
      />
      <FormField
        id={fieldId('phone')}
        label="휴대전화"
        requirement="optional"
        hint={SIGNUP_HINTS.phone}
        error={errors.phone}
        type="tel"
        inputMode="tel"
        autoComplete={identityAutoComplete(subject, 'tel')}
        {...bind('phone')}
      />
      <FormField
        id={fieldId('password')}
        label={passwordLabel}
        requirement="required"
        hint={SIGNUP_HINTS.password}
        error={errors.password}
        type="password"
        autoComplete="new-password"
        {...bind('password')}
      />
      <FormField
        id={fieldId('password_confirm')}
        label="비밀번호 확인"
        requirement="required"
        hint={SIGNUP_HINTS.password_confirm}
        error={errors.password_confirm}
        type="password"
        autoComplete="new-password"
        {...bind('password_confirm')}
      />
    </>
  );
}

/** 정보 수정 입력란 3개(표시 이름·이메일·휴대전화). 내 정보(S2)와 관리자 회원 정보 수정(S5, subject='other')이 쓴다. */
export function ProfileFormFields({
  fieldId,
  bind,
  errors,
  subject = 'self',
}: AccountFieldsProps<ProfileField>) {
  return (
    <>
      <FormField
        id={fieldId('display_name')}
        label="표시 이름"
        requirement="required"
        hint={PROFILE_HINTS.display_name}
        error={errors.display_name}
        autoComplete={identityAutoComplete(subject, 'nickname')}
        {...bind('display_name')}
      />
      <FormField
        id={fieldId('email')}
        label="이메일"
        requirement="required"
        hint={PROFILE_HINTS.email}
        error={errors.email}
        inputMode="email"
        autoComplete={identityAutoComplete(subject, 'email')}
        autoCapitalize="none"
        spellCheck={false}
        {...bind('email')}
      />
      <FormField
        id={fieldId('phone')}
        label="휴대전화"
        requirement="optional"
        hint={PROFILE_HINTS.phone}
        error={errors.phone}
        type="tel"
        inputMode="tel"
        autoComplete={identityAutoComplete(subject, 'tel')}
        {...bind('phone')}
      />
    </>
  );
}
