import { describe, expect, it } from 'vitest';
import {
  characterLength,
  validateDisplayName,
  validateEmail,
  validateLoginId,
  validatePassword,
  validatePasswordChange,
  validatePasswordConfirm,
  validatePhone,
  validateProfileUpdate,
  validateSignup,
  validateTemporaryPasswordChange,
  VALIDATION_MESSAGES,
} from './validation';

const repeat = (char: string, count: number) => char.repeat(count);

describe('로그인 아이디(R-2 ①)', () => {
  it('3자는 거부하고 4자·20자는 허용하며 21자는 거부한다', () => {
    expect(validateLoginId('abc')).toEqual({ ok: false, error: VALIDATION_MESSAGES.loginIdFormat });
    expect(validateLoginId('abcd')).toEqual({ ok: true, value: 'abcd' });
    expect(validateLoginId(repeat('a', 20))).toEqual({ ok: true, value: repeat('a', 20) });
    expect(validateLoginId(repeat('a', 21))).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.loginIdFormat,
    });
  });

  it('앞뒤 공백을 지우고 대문자를 소문자로 바꾼 값을 돌려준다', () => {
    expect(validateLoginId('  User_01-A  ')).toEqual({ ok: true, value: 'user_01-a' });
    // 공백을 지운 뒤 길이를 센다: '  abc  '는 3자다.
    expect(validateLoginId('  abc  ').ok).toBe(false);
  });

  it.each([
    ['마침표', 'user.name'],
    ['가운데 공백', 'user name'],
    ['한글', '사용자아이디'],
    ['@', 'user@name'],
  ])('허용하지 않는 문자(%s)는 거부한다', (_label, value) => {
    expect(validateLoginId(value)).toEqual({ ok: false, error: VALIDATION_MESSAGES.loginIdFormat });
  });

  it('비었거나 공백뿐이면 필수 오류다', () => {
    expect(validateLoginId('')).toEqual({ ok: false, error: VALIDATION_MESSAGES.loginIdRequired });
    expect(validateLoginId('   ')).toEqual({ ok: false, error: VALIDATION_MESSAGES.loginIdRequired });
  });
});

describe('표시 이름(R-2 ②)', () => {
  it('공백만 입력하면 필수 오류이고, 앞뒤 공백을 지운 값을 돌려준다', () => {
    expect(validateDisplayName('   ')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.displayNameRequired,
    });
    expect(validateDisplayName('')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.displayNameRequired,
    });
    expect(validateDisplayName('  홍길동 ')).toEqual({ ok: true, value: '홍길동' });
  });
});

describe('이메일(R-2 ③)', () => {
  it('앞뒤 공백을 지운 값을 돌려준다(대소문자는 바꾸지 않는다)', () => {
    expect(validateEmail('  Name@Example.com ')).toEqual({ ok: true, value: 'Name@Example.com' });
  });

  it.each(['name', 'name@', '@example.com', 'name@example', 'na me@example.com', 'a@b@c.com', 'name@.com', 'name@example..com'])(
    '형식 오류(%s)는 거부한다',
    (value) => {
      expect(validateEmail(value)).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailFormat });
    },
  );

  it('비었거나 공백뿐이면 필수 오류다', () => {
    expect(validateEmail('  ')).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailRequired });
  });
});

describe('휴대전화(R-2 ④)', () => {
  it('010-1234-5678은 01012345678로 허용한다(공백도 지운다)', () => {
    expect(validatePhone('010-1234-5678')).toEqual({ ok: true, value: '01012345678' });
    expect(validatePhone(' 010 1234 5678 ')).toEqual({ ok: true, value: '01012345678' });
    expect(validatePhone('02-1234-5678')).toEqual({ ok: true, value: '0212345678' });
  });

  it('숫자 10자리·11자리는 허용하고 9자리·12자리는 거부한다', () => {
    expect(validatePhone('0212345678')).toEqual({ ok: true, value: '0212345678' });
    expect(validatePhone('01012345678')).toEqual({ ok: true, value: '01012345678' });
    expect(validatePhone('021234567')).toEqual({ ok: false, error: VALIDATION_MESSAGES.phoneFormat });
    expect(validatePhone('010123456789')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.phoneFormat,
    });
  });

  it('숫자가 아닌 문자는 거부한다', () => {
    expect(validatePhone('010-1234-567a')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.phoneFormat,
    });
  });

  it('빈 값(공백·하이픈만 포함)은 null이다', () => {
    expect(validatePhone('')).toEqual({ ok: true, value: null });
    expect(validatePhone('  - ')).toEqual({ ok: true, value: null });
  });
});

describe('비밀번호(R-2 ⑤)', () => {
  it('11자는 거부하고 12자·128자는 허용하며 129자는 거부한다', () => {
    expect(validatePassword(repeat('a', 11))).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.passwordLength,
    });
    expect(validatePassword(repeat('a', 12))).toEqual({ ok: true, value: repeat('a', 12) });
    expect(validatePassword(repeat('a', 128))).toEqual({ ok: true, value: repeat('a', 128) });
    expect(validatePassword(repeat('a', 129))).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.passwordLength,
    });
  });

  it('앞뒤 공백을 지우지 않고 길이에 넣는다', () => {
    // 공백 포함 12자: 공백을 지우면 10자라 실패해야 하지만 지우지 않으므로 통과한다.
    expect(validatePassword(' abcdefghij ')).toEqual({ ok: true, value: ' abcdefghij ' });
    // 공백 포함 11자는 거부한다.
    expect(validatePassword(' abcdefghi ').ok).toBe(false);
  });

  it('문자 조합(숫자·특수문자)을 강제하지 않는다', () => {
    expect(validatePassword('aaaaaaaaaaaa').ok).toBe(true);
  });

  it('길이는 코드 포인트 기준으로 센다(서버와 같음)', () => {
    expect(characterLength('😀😀')).toBe(2);
    expect(validatePassword(repeat('😀', 12))).toEqual({ ok: true, value: repeat('😀', 12) });
    expect(validatePassword(repeat('😀', 11)).ok).toBe(false);
  });

  it('비었으면 필수 오류다', () => {
    expect(validatePassword('')).toEqual({ ok: false, error: VALIDATION_MESSAGES.passwordRequired });
  });
});

describe('비밀번호 확인(R-2 ⑥)', () => {
  it('비밀번호와 다르면 불일치 오류다(앞뒤 공백 차이도 다르다)', () => {
    expect(validatePasswordConfirm('abcdefghijkl', 'abcdefghijkm')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.passwordConfirmMismatch,
    });
    expect(validatePasswordConfirm('abcdefghijkl', 'abcdefghijkl ')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.passwordConfirmMismatch,
    });
    expect(validatePasswordConfirm('abcdefghijkl', 'abcdefghijkl')).toEqual({
      ok: true,
      value: 'abcdefghijkl',
    });
  });

  it('비었으면 필수 오류다', () => {
    expect(validatePasswordConfirm('abcdefghijkl', '')).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.passwordConfirmRequired,
    });
  });
});

describe('폼 단위 검사와 전송 값', () => {
  it('가입: 모든 항목을 정규화한 전송 본문을 만든다', () => {
    expect(
      validateSignup({
        login_id: '  New_User ',
        display_name: ' 새 사용자 ',
        email: ' new@example.com ',
        phone: '010-1234-5678',
        password: ' pass word 12 ',
        password_confirm: ' pass word 12 ',
      }),
    ).toEqual({
      ok: true,
      value: {
        login_id: 'new_user',
        display_name: '새 사용자',
        email: 'new@example.com',
        phone: '01012345678',
        password: ' pass word 12 ',
        password_confirm: ' pass word 12 ',
      },
    });
  });

  it('가입: 실패한 항목마다 오류를 모은다', () => {
    expect(
      validateSignup({
        login_id: 'ab',
        display_name: ' ',
        email: 'bad',
        phone: '123',
        password: 'short',
        password_confirm: 'other',
      }),
    ).toEqual({
      ok: false,
      errors: {
        login_id: VALIDATION_MESSAGES.loginIdFormat,
        display_name: VALIDATION_MESSAGES.displayNameRequired,
        email: VALIDATION_MESSAGES.emailFormat,
        phone: VALIDATION_MESSAGES.phoneFormat,
        password: VALIDATION_MESSAGES.passwordLength,
        password_confirm: VALIDATION_MESSAGES.passwordConfirmMismatch,
      },
    });
  });

  it('내 정보: 휴대전화를 비우면 phone: null(삭제)이다', () => {
    expect(validateProfileUpdate({ display_name: ' 이름 ', email: 'a@b.co', phone: '' })).toEqual({
      ok: true,
      value: { display_name: '이름', email: 'a@b.co', phone: null },
    });
  });

  it('비밀번호 변경: 현재 비밀번호는 비었는지만 보고 새 비밀번호는 길이·확인을 본다', () => {
    expect(
      validatePasswordChange({
        current_password: 'short',
        new_password: 'new-password-1',
        new_password_confirm: 'new-password-1',
      }),
    ).toEqual({
      ok: true,
      value: {
        current_password: 'short',
        new_password: 'new-password-1',
        new_password_confirm: 'new-password-1',
      },
    });
    expect(
      validatePasswordChange({ current_password: '', new_password: '', new_password_confirm: '' }),
    ).toEqual({
      ok: false,
      errors: {
        current_password: VALIDATION_MESSAGES.currentPasswordRequired,
        new_password: VALIDATION_MESSAGES.newPasswordRequired,
        new_password_confirm: VALIDATION_MESSAGES.newPasswordConfirmRequired,
      },
    });
  });

  it('임시 비밀번호 변경: 새 비밀번호 길이와 확인 일치를 본다', () => {
    expect(
      validateTemporaryPasswordChange({
        new_password: repeat('a', 11),
        new_password_confirm: repeat('a', 12),
      }),
    ).toEqual({
      ok: false,
      errors: {
        new_password: VALIDATION_MESSAGES.passwordLength,
        new_password_confirm: VALIDATION_MESSAGES.passwordConfirmMismatch,
      },
    });
  });
});
