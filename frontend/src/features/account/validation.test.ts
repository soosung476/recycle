import { describe, expect, it } from 'vitest';
import {
  characterLength,
  DISPLAY_NAME_MAX_LENGTH,
  EMAIL_MAX_LENGTH,
  EMAIL_PATTERN,
  normalizeEmail,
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

describe('표시 이름(R-2 ②, S3 R-3 ②③)', () => {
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

  it('50자는 허용하고 51자는 거부한다(앞뒤 공백은 빼고 센다)', () => {
    expect(DISPLAY_NAME_MAX_LENGTH).toBe(50);
    expect(validateDisplayName(repeat('가', 50))).toEqual({ ok: true, value: repeat('가', 50) });
    expect(validateDisplayName(`  ${repeat('a', 50)}  `)).toEqual({ ok: true, value: repeat('a', 50) });
    expect(validateDisplayName(repeat('가', 51))).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.displayNameLength,
    });
  });

  it('길이는 코드 포인트로 센다: 이모지 50개는 허용하고 51개는 거부한다', () => {
    // UTF-16 코드 단위로는 100자이지만 서버(Python len)는 50자로 센다.
    expect(repeat('😀', 50).length).toBe(100);
    expect(validateDisplayName(repeat('😀', 50))).toEqual({ ok: true, value: repeat('😀', 50) });
    expect(validateDisplayName(repeat('😀', 51))).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.displayNameLength,
    });
  });

  it.each([
    ['폭 없는 공백(U+200B)만', '\u200B'],
    ['한글 채움 문자(U+3164 ㅤ)만', '\u3164'],
    ['U+200B와 공백 조합', '\u200B '],
    ['U+200B·U+3164·공백 조합', ' \u200B\u3164 \u200B'],
    ['한글 초성·중성 채움(U+115F·U+1160)', '\u115F\u1160'],
    ['반각 한글 채움(U+FFA0)과 빈 점자(U+2800)', '\uFFA0\u2800'],
    ['결합 표시(Mn U+0301·Me U+20DD)', '\u0301\u20DD'],
    ['제어 문자(Cc U+0007)와 서식 문자(Cf U+FEFF·U+2060)', '\u0007\uFEFF\u2060'],
    ['전각 공백(U+3000)', '\u3000\u3000'],
  ])('보이는 글자가 없으면(%s) 표시 이름 필수 오류다', (_label, value) => {
    expect(validateDisplayName(value)).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.displayNameRequired,
    });
  });

  it('보이는 글자가 하나라도 있으면 그대로 허용한다', () => {
    expect(validateDisplayName('\u200B가')).toEqual({ ok: true, value: '\u200B가' });
    expect(validateDisplayName('é')).toEqual({ ok: true, value: 'é' });
  });
});

/** 정규식을 만족하는 정확히 length자 이메일(로컬부 64자 + 63자 이하 라벨 + .com) */
function emailOfLength(length: number): string {
  const local = repeat('a', 64);
  const tld = '.com';
  let remaining = length - local.length - 1 - tld.length;
  const labels: string[] = [];
  while (remaining > 0) {
    // 라벨 뒤 마침표 1자를 함께 센다. 마지막 라벨은 마침표가 필요 없다.
    const size = Math.min(63, labels.length === 0 ? remaining : remaining - 1);
    labels.push(repeat('b', size));
    remaining -= size + (labels.length > 1 ? 1 : 0);
  }
  const email = `${local}@${labels.join('.')}${tld}`;
  if (email.length !== length) throw new Error(`이메일 길이 계산 오류: ${email.length}`);
  return email;
}

describe('이메일(R-2 ③, S3 R-3 ①)', () => {
  it('앞뒤 공백을 지우고 소문자로 바꾼 값을 돌려준다', () => {
    expect(validateEmail('  Name@Example.com ')).toEqual({ ok: true, value: 'name@example.com' });
    expect(validateEmail(' A@Example.COM ')).toEqual({ ok: true, value: 'a@example.com' });
    expect(normalizeEmail(' A@Example.COM ')).toBe('a@example.com');
  });

  it('user.name+tag@example.co.kr 같은 일반 형식은 허용한다', () => {
    expect(validateEmail('user.name+tag@example.co.kr')).toEqual({
      ok: true,
      value: 'user.name+tag@example.co.kr',
    });
    expect(validateEmail("o'brien!#$%&*/=?^_`{|}~-@sub-domain.example.org").ok).toBe(true);
  });

  it.each([
    ['최상위 도메인이 숫자', 'a@b.1'],
    ['한글 로컬부', '사용자@example.com'],
    ['한글 도메인', 'a@예시.com'],
    ['마침표로 시작하는 로컬부', '.a@b.com'],
    ['연속 마침표', 'a..b@c.com'],
    ['하이픈으로 시작하는 도메인 라벨', 'a@-b.com'],
    ['최상위 도메인 없음', 'a@b'],
    ['마침표로 끝나는 로컬부', 'a.@b.com'],
    ['하이픈으로 끝나는 도메인 라벨', 'a@b-.com'],
    ['한 글자 최상위 도메인', 'a@b.c'],
    ['켈빈 기호(소문자로 바꾸면 ASCII)', 'a@\u212Aorea.com'],
  ])('형식 오류(%s: %s)는 거부한다', (_label, value) => {
    expect(validateEmail(value)).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailFormat });
  });

  it.each(['name', 'name@', '@example.com', 'name@example', 'na me@example.com', 'a@b@c.com', 'name@.com', 'name@example..com'])(
    '형식 오류(%s)는 거부한다',
    (value) => {
      expect(validateEmail(value)).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailFormat });
    },
  );

  it('254자는 허용하고 255자는 거부한다', () => {
    expect(EMAIL_MAX_LENGTH).toBe(254);
    const email254 = emailOfLength(254);
    const email255 = emailOfLength(255);
    // 길이만 다르고 둘 다 정규식은 만족한다.
    expect(EMAIL_PATTERN.test(email254)).toBe(true);
    expect(EMAIL_PATTERN.test(email255)).toBe(true);
    expect(validateEmail(email254)).toEqual({ ok: true, value: email254 });
    expect(validateEmail(email255)).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailLength });
    // 앞뒤 공백은 지운 뒤 센다.
    expect(validateEmail(`  ${email254}  `)).toEqual({ ok: true, value: email254 });
  });

  it('검사 순서는 백엔드와 같아 255자를 넘으면서 ASCII가 아닌 값은 길이 오류다', () => {
    // 로컬부 앞 글자를 한글로 바꿔 255자(코드 포인트)·비ASCII로 만든다.
    const nonAscii255 = `가${emailOfLength(255).slice(1)}`;
    expect(Array.from(nonAscii255)).toHaveLength(255);
    expect(validateEmail(nonAscii255)).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailLength });
    // 254자 이하이면 ASCII·형식 오류다.
    const nonAscii254 = `가${emailOfLength(254).slice(1)}`;
    expect(validateEmail(nonAscii254)).toEqual({ ok: false, error: VALIDATION_MESSAGES.emailFormat });
  });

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
    expect(validatePassword(repeat('😀', 11))).toEqual({
      ok: false,
      error: VALIDATION_MESSAGES.passwordLength,
    });
    // 128·129자 경계도 코드 포인트로 센다(이모지 128개는 UTF-16 코드 단위로 256자다).
    expect(validatePassword(repeat('😀', 128))).toEqual({ ok: true, value: repeat('😀', 128) });
    expect(validatePassword(repeat('😀', 129)).ok).toBe(false);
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
        email: ' New@Example.com ',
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
