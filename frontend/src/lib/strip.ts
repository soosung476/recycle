/**
 * 서버(Python `str.strip()`, 인자 없음)와 같은 문자 집합으로 앞뒤 공백을 지운다.
 *
 * JS `String.prototype.trim`과 다른 점:
 * - U+FEFF(BOM)는 Python에서 공백이 아니므로 지우지 않는다.
 * - U+001C~U+001F(정보 구분 문자)·U+0085(NEL)는 Python에서 공백이므로 지운다.
 *
 * 서버로 보내는 값의 정규화와 서버 규칙을 흉내 내는 검증·목 서버는 `String.prototype.trim` 대신 이 함수를 쓴다.
 */
const PYTHON_WHITESPACE =
  '\\t\\n\\v\\f\\r\\u001C-\\u001F \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';

const LEADING = new RegExp(`^[${PYTHON_WHITESPACE}]+`);
const TRAILING = new RegExp(`[${PYTHON_WHITESPACE}]+$`);

export function stripLikeServer(value: string): string {
  return value.replace(LEADING, '').replace(TRAILING, '');
}
