/**
 * 계정 입력 폼의 항목·안내 문구. 가입(S2)·내 정보(S2)·관리자 회원 등록·정보 수정(S5)이 함께 쓴다.
 */
import type { ProfileField, SignupField } from './validation';

/** 가입·회원 등록 항목(화면 순서). 서버 오류 field를 붙일 수 있는 입력란이다. */
export const SIGNUP_FIELDS: readonly SignupField[] = [
  'login_id',
  'display_name',
  'email',
  'phone',
  'password',
  'password_confirm',
];

/** 실패하면 비우는 입력란 */
export const SIGNUP_SECRET_FIELDS: readonly SignupField[] = ['password', 'password_confirm'];

export const SIGNUP_HINTS = {
  login_id: '영문·숫자·밑줄(_)·하이픈(-) 4~20자입니다. 대문자는 소문자로 저장되며 가입 뒤에는 바꿀 수 없습니다.',
  display_name: '화면에 표시할 이름입니다. 50자 이하입니다.',
  email: '예: name@example.com. 영문 소문자로 저장하며, 다른 계정이 쓰는 이메일은 쓸 수 없습니다.',
  phone: '숫자 10~11자리입니다. 하이픈(-)을 넣어도 되고, 비워 두어도 됩니다.',
  password: '12~128자입니다. 문자 조합은 자유이며 공백도 그대로 씁니다.',
  password_confirm: '비밀번호를 한 번 더 입력해 주세요.',
} as const;

/** 정보 수정 항목(화면 순서) */
export const PROFILE_FIELDS: readonly ProfileField[] = ['display_name', 'email', 'phone'];

export const PROFILE_HINTS = {
  display_name: '화면에 표시할 이름입니다. 50자 이하입니다.',
  email: '예: name@example.com. 영문 소문자로 저장하며, 다른 계정이 쓰는 이메일은 쓸 수 없습니다.',
  phone: '숫자 10~11자리입니다. 하이픈(-)을 넣어도 되고, 비우고 저장하면 삭제합니다.',
} as const;
