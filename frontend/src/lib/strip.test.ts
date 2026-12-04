import { describe, expect, it } from 'vitest';
import { stripLikeServer } from './strip';

/** Python 3.12 `str.isspace()`가 참인 문자 전체(`[c for c in range(0x110000) if chr(c).isspace()]`) */
const PYTHON_WHITESPACE_CODE_POINTS = [
  0x9, 0xa, 0xb, 0xc, 0xd, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
  0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f,
  0x3000,
];

describe('stripLikeServer(Python str.strip()과 같은 공백 제거)', () => {
  it('U+FEFF는 Python에서 공백이 아니므로 그대로 둔다(JS trim과 다름)', () => {
    expect(stripLikeServer('﻿ab﻿')).toBe('﻿ab﻿');
  });

  it('U+001C~U+001F·U+0085는 Python처럼 지운다(JS trim과 다름)', () => {
    expect(stripLikeServer('\u001Cab\u0085')).toBe('ab');
    expect(stripLikeServer('\u001D\u001E\u001Fab\u001F')).toBe('ab');
  });

  it('일반 공백·전각 공백·탭·줄바꿈을 지운다', () => {
    expect(stripLikeServer(' 　ab \t\n')).toBe('ab');
  });

  it('가운데 공백은 남기고, 공백만 있으면 빈 값이다', () => {
    expect(stripLikeServer('  a b  ')).toBe('a b');
    expect(stripLikeServer(' \t ')).toBe('');
    expect(stripLikeServer('')).toBe('');
  });

  it('Python 공백 문자 집합 전체를 앞뒤에서 지우고, 그 밖의 문자는 지우지 않는다', () => {
    const all = String.fromCodePoint(...PYTHON_WHITESPACE_CODE_POINTS);
    expect(stripLikeServer(`${all}x${all}`)).toBe('x');
    // 공백이 아닌 경계 문자: 제로 폭 공백(U+200B)·U+180E는 Python에서도 공백이 아니다.
    expect(stripLikeServer('​x᠎')).toBe('​x᠎');
  });
});
