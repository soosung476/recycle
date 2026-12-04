/**
 * 계정 입력 규칙(R-2). 가입·내 정보·비밀번호 화면과 MSW 목 서버가 함께 쓰는 순수 함수다.
 * 규칙은 서버 계약과 같다(명세 7.1 '회원 가입 입력 항목').
 *
 * 각 검사 함수는 정규화한 값(전송 값) 또는 화면에 보일 오류 문구를 돌려준다.
 *
 * 이메일·표시 이름·길이 규칙은 백엔드(`backend/app/members/validation.py`)와 같게 맞춘다(F5).
 * 길이는 서버(Python `len`)처럼 유니코드 코드 포인트로 센다.
 */
import type {
  ChangePasswordRequest,
  ChangeTemporaryPasswordRequest,
  SignupRequest,
  UpdateMyProfileRequest,
} from '../../api/types';
import type { FieldErrors } from '../../components/form/formErrors';
import { stripLikeServer } from '../../lib/strip';

export const LOGIN_ID_PATTERN = /^[a-z0-9_-]{4,20}$/;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const PHONE_PATTERN = /^\d{10,11}$/;
/**
 * 백엔드와 같은 이메일 정규식(ASCII). 로컬부는 마침표로 시작·끝나거나 연속될 수 없고,
 * 도메인은 하이픈으로 시작·끝나지 않는 63자 이하 라벨과 영문 2~63자 최상위 도메인으로 이뤄진다.
 */
export const EMAIL_PATTERN =
  /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
export const EMAIL_MAX_LENGTH = 254;
export const DISPLAY_NAME_MAX_LENGTH = 50;
/**
 * 보이는 글자가 없는 표시 이름: 공백·서식(Cf)·제어(Cc)·결합 표시(Mn·Me) 문자와
 * 한글 채움 문자(U+115F·U+1160·U+3164·U+FFA0)·빈 점자(U+2800)로만 이뤄진 값(서버와 같음)
 */
const INVISIBLE_ONLY_PATTERN = /^[\s\p{Cf}\p{Cc}\p{Mn}\p{Me}\u115F\u1160\u3164\uFFA0\u2800]*$/u;

export const VALIDATION_MESSAGES = {
  loginIdRequired: '아이디를 입력해 주세요.',
  loginIdFormat: '아이디는 영문·숫자·밑줄(_)·하이픈(-)으로 4~20자를 입력해 주세요.',
  displayNameRequired: '표시 이름을 입력해 주세요.',
  displayNameLength: `표시 이름은 ${DISPLAY_NAME_MAX_LENGTH}자 이하로 입력해 주세요.`,
  emailRequired: '이메일을 입력해 주세요.',
  emailFormat: '이메일 형식이 올바르지 않습니다.',
  emailLength: `이메일은 ${EMAIL_MAX_LENGTH}자 이하로 입력해 주세요.`,
  phoneFormat: '휴대전화 번호는 숫자 10~11자리로 입력해 주세요.',
  passwordRequired: '비밀번호를 입력해 주세요.',
  passwordLength: `비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상 ${PASSWORD_MAX_LENGTH}자 이하로 입력해 주세요.`,
  passwordConfirmRequired: '비밀번호 확인을 입력해 주세요.',
  passwordConfirmMismatch: '비밀번호가 일치하지 않습니다.',
  currentPasswordRequired: '현재 비밀번호를 입력해 주세요.',
  newPasswordRequired: '새 비밀번호를 입력해 주세요.',
  newPasswordConfirmRequired: '새 비밀번호 확인을 입력해 주세요.',
} as const;

export type FieldResult<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): FieldResult<T> => ({ ok: true, value });
const fail = <T>(error: string): FieldResult<T> => ({ ok: false, error });

/** 앞뒤 공백을 지우고 소문자로 바꾼다(A18). */
export function normalizeLoginId(raw: string): string {
  return stripLikeServer(raw).toLowerCase();
}

/** 공백과 하이픈을 모두 지운다. */
export function normalizePhone(raw: string): string {
  return raw.replace(/[\s-]/g, '');
}

/** 문자 수(유니코드 코드 포인트 기준). 서버(Python len)와 같게 센다. */
export function characterLength(value: string): number {
  return Array.from(value).length;
}

export function validateLoginId(raw: string): FieldResult<string> {
  const value = normalizeLoginId(raw);
  if (value === '') return fail(VALIDATION_MESSAGES.loginIdRequired);
  if (!LOGIN_ID_PATTERN.test(value)) return fail(VALIDATION_MESSAGES.loginIdFormat);
  return ok(value);
}

/** 앞뒤 공백을 지우고 소문자로 바꾼다(백엔드와 같은 정규화). */
export function normalizeEmail(raw: string): string {
  return stripLikeServer(raw).toLowerCase();
}

/** 모든 문자가 ASCII(U+0000~U+007F)이면 true */
function isAscii(value: string): boolean {
  for (const char of value) {
    if ((char.codePointAt(0) ?? 0) > 0x7f) return false;
  }
  return true;
}

/** 보이는 글자가 하나도 없으면(빈 값 포함) true */
export function isVisuallyEmpty(value: string): boolean {
  return INVISIBLE_ONLY_PATTERN.test(value);
}

/** 앞뒤 공백을 지운 값. 보이는 글자가 없으면 필수 오류, 50자(코드 포인트)를 넘으면 길이 오류다. */
export function validateDisplayName(raw: string): FieldResult<string> {
  const value = stripLikeServer(raw);
  if (isVisuallyEmpty(value)) return fail(VALIDATION_MESSAGES.displayNameRequired);
  if (characterLength(value) > DISPLAY_NAME_MAX_LENGTH) {
    return fail(VALIDATION_MESSAGES.displayNameLength);
  }
  return ok(value);
}

/**
 * 앞뒤 공백을 지우고 소문자로 바꾼 값(전송 값). ASCII만, 254자 이하, 백엔드와 같은 정규식이다.
 * 검사 순서도 백엔드(normalize_email)와 같다: 필수 → 길이(소문자 값, 코드 포인트) → ASCII·형식.
 */
export function validateEmail(raw: string): FieldResult<string> {
  const trimmed = stripLikeServer(raw);
  const value = normalizeEmail(trimmed);
  if (value === '') return fail(VALIDATION_MESSAGES.emailRequired);
  if (characterLength(value) > EMAIL_MAX_LENGTH) return fail(VALIDATION_MESSAGES.emailLength);
  // ASCII는 소문자로 바꾸기 전 값으로 본다(예: 켈빈 기호 U+212A는 소문자로 바꾸면 ASCII 'k'가 된다).
  if (!isAscii(trimmed) || !EMAIL_PATTERN.test(value)) return fail(VALIDATION_MESSAGES.emailFormat);
  return ok(value);
}

/** 선택 항목. 빈 값(공백·하이픈만 포함)이면 null(없음·삭제)이다. */
export function validatePhone(raw: string): FieldResult<string | null> {
  const value = normalizePhone(raw);
  if (value === '') return ok(null);
  if (!PHONE_PATTERN.test(value)) return fail(VALIDATION_MESSAGES.phoneFormat);
  return ok(value);
}

/** 길이만 검사한다. 공백을 지우지 않고 문자 조합도 강제하지 않는다. */
export function validatePassword(
  raw: string,
  requiredMessage: string = VALIDATION_MESSAGES.passwordRequired,
): FieldResult<string> {
  if (raw === '') return fail(requiredMessage);
  const length = characterLength(raw);
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    return fail(VALIDATION_MESSAGES.passwordLength);
  }
  return ok(raw);
}

export function validatePasswordConfirm(
  password: string,
  confirm: string,
  requiredMessage: string = VALIDATION_MESSAGES.passwordConfirmRequired,
): FieldResult<string> {
  if (confirm === '') return fail(requiredMessage);
  if (confirm !== password) return fail(VALIDATION_MESSAGES.passwordConfirmMismatch);
  return ok(confirm);
}

export type FormValidation<F extends string, T> =
  | { ok: true; value: T }
  | { ok: false; errors: FieldErrors<F> };

type Checks<F extends string> = { [K in F]: FieldResult<unknown> };

/** 항목별 결과를 모아 전부 통과하면 값, 아니면 항목별 오류를 돌려준다. */
function collect<F extends string, T>(checks: Checks<F>, build: () => T): FormValidation<F, T> {
  const errors: FieldErrors<F> = {};
  for (const key of Object.keys(checks) as F[]) {
    const result = checks[key];
    if (!result.ok) errors[key] = result.error;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: build() };
}

function valueOf<T>(result: FieldResult<T>): T {
  if (!result.ok) throw new Error('검사를 통과하지 않은 값입니다.');
  return result.value;
}

export type SignupField = keyof SignupRequest;
export type SignupInput = Record<SignupField, string>;

/** 회원 가입 입력 → 전송 본문(정규화 값) */
export function validateSignup(input: SignupInput): FormValidation<SignupField, SignupRequest> {
  const checks = {
    login_id: validateLoginId(input.login_id),
    display_name: validateDisplayName(input.display_name),
    email: validateEmail(input.email),
    phone: validatePhone(input.phone),
    password: validatePassword(input.password),
    password_confirm: validatePasswordConfirm(input.password, input.password_confirm),
  };
  return collect(checks, () => ({
    login_id: valueOf(checks.login_id),
    display_name: valueOf(checks.display_name),
    email: valueOf(checks.email),
    phone: valueOf(checks.phone),
    password: valueOf(checks.password),
    password_confirm: valueOf(checks.password_confirm),
  }));
}

export type ProfileField = keyof UpdateMyProfileRequest;
export type ProfileInput = Record<ProfileField, string>;
/**
 * 화면이 보내는 내 정보 수정 본문. 서버 계약(UpdateMyProfileRequest)은 세 항목이 모두 선택·null 허용이지만,
 * 화면은 세 항목을 늘 채워 보내고 null은 휴대전화 삭제에만 쓴다.
 */
export type ProfileUpdateBody = Required<UpdateMyProfileRequest> & { display_name: string; email: string };

/** 내 정보 수정 입력 → 전송 본문(정규화 값). 휴대전화를 비우면 null(삭제)이다. */
export function validateProfileUpdate(
  input: ProfileInput,
): FormValidation<ProfileField, ProfileUpdateBody> {
  const checks = {
    display_name: validateDisplayName(input.display_name),
    email: validateEmail(input.email),
    phone: validatePhone(input.phone),
  };
  return collect(checks, () => ({
    display_name: valueOf(checks.display_name),
    email: valueOf(checks.email),
    phone: valueOf(checks.phone),
  }));
}

export type PasswordChangeField = keyof ChangePasswordRequest;
export type PasswordChangeInput = Record<PasswordChangeField, string>;

/** 비밀번호 변경. 현재 비밀번호는 비어 있는지만 본다(이전 규칙으로 만든 비밀번호일 수 있다). */
export function validatePasswordChange(
  input: PasswordChangeInput,
): FormValidation<PasswordChangeField, ChangePasswordRequest> {
  const checks = {
    current_password:
      input.current_password === ''
        ? fail<string>(VALIDATION_MESSAGES.currentPasswordRequired)
        : ok(input.current_password),
    new_password: validatePassword(input.new_password, VALIDATION_MESSAGES.newPasswordRequired),
    new_password_confirm: validatePasswordConfirm(
      input.new_password,
      input.new_password_confirm,
      VALIDATION_MESSAGES.newPasswordConfirmRequired,
    ),
  };
  return collect(checks, () => ({
    current_password: valueOf(checks.current_password),
    new_password: valueOf(checks.new_password),
    new_password_confirm: valueOf(checks.new_password_confirm),
  }));
}

export type TemporaryPasswordField = keyof ChangeTemporaryPasswordRequest;
export type TemporaryPasswordInput = Record<TemporaryPasswordField, string>;

export function validateTemporaryPasswordChange(
  input: TemporaryPasswordInput,
): FormValidation<TemporaryPasswordField, ChangeTemporaryPasswordRequest> {
  const checks = {
    new_password: validatePassword(input.new_password, VALIDATION_MESSAGES.newPasswordRequired),
    new_password_confirm: validatePasswordConfirm(
      input.new_password,
      input.new_password_confirm,
      VALIDATION_MESSAGES.newPasswordConfirmRequired,
    ),
  };
  return collect(checks, () => ({
    new_password: valueOf(checks.new_password),
    new_password_confirm: valueOf(checks.new_password_confirm),
  }));
}
