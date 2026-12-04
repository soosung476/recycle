/**
 * `api:check`의 비교 로직(순수 함수). 파일·프로세스를 다루지 않아 단위 테스트할 수 있다.
 */

/** openapi-typescript 호출 인자(입력 파일 뒤에 붙인다). `api:types`와 `api:check`가 같은 값을 쓴다. */
export const OPENAPI_TS_FLAGS = ['--root-types', '--root-types-no-schema-prefix'] as const;

export type SchemaCompareResult =
  | { same: true }
  | {
      same: false;
      /** 처음 다른 줄 번호(1부터) */
      line: number;
      /** 커밋된 파일의 그 줄(파일이 더 짧으면 null) */
      committed: string | null;
      /** 지금 생성한 결과의 그 줄(결과가 더 짧으면 null) */
      generated: string | null;
    };

/** 줄바꿈 차이(CRLF·LF)는 무시하고 줄 단위로 비교한다. */
export function compareGeneratedSchema(committed: string, generated: string): SchemaCompareResult {
  const a = committed.replace(/\r\n/g, '\n').split('\n');
  const b = generated.replace(/\r\n/g, '\n').split('\n');
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = i < a.length ? a[i] : null;
    const right = i < b.length ? b[i] : null;
    if (left !== right) {
      return { same: false, line: i + 1, committed: left, generated: right };
    }
  }
  return { same: true };
}

/** 비교 결과를 사람이 읽을 안내문으로 만든다. 같으면 빈 문자열이다. */
export function describeSchemaMismatch(result: SchemaCompareResult, schemaPath: string): string {
  if (result.same) return '';
  return [
    `${schemaPath}가 openapi.json에서 생성한 결과와 다릅니다(${result.line}행).`,
    `  커밋된 값: ${result.committed ?? '(파일 끝)'}`,
    `  생성한 값: ${result.generated ?? '(파일 끝)'}`,
    '생성 파일은 손으로 고치지 않습니다. frontend/에서 다음을 실행해 다시 만드세요.',
    '  npm run api:export   # 백엔드 계약이 바뀌었으면 openapi.json부터 다시 내보낸다',
    '  npm run api:types    # openapi.json → src/api/generated/schema.ts',
  ].join('\n');
}
