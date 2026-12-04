import openapiTS, { astToString, COMMENT_HEADER } from 'openapi-typescript';
import { describe, expect, it } from 'vitest';
import { compareGeneratedSchema, describeSchemaMismatch } from './apiTypesDiff.ts';

/** 필드 하나짜리 작은 openapi 문서 */
function documentWith(loginIdType: 'string' | 'integer'): string {
  return JSON.stringify({
    openapi: '3.1.0',
    info: { title: 't', version: '0' },
    paths: {},
    components: {
      schemas: {
        AuthUser: {
          type: 'object',
          properties: { id: { type: 'string' }, login_id: { type: loginIdType } },
          required: ['id', 'login_id'],
        },
      },
    },
  });
}

/** api:types와 같은 옵션(--root-types --root-types-no-schema-prefix)으로 생성한다. */
async function generate(document: string): Promise<string> {
  const ast = await openapiTS(document, { rootTypes: true, rootTypesNoSchemaPrefix: true, silent: true });
  return `${COMMENT_HEADER}${astToString(ast)}`;
}

describe('compareGeneratedSchema', () => {
  it('같은 문서에서 생성한 결과는 같다고 본다', async () => {
    const committed = await generate(documentWith('string'));
    const generated = await generate(documentWith('string'));
    expect(compareGeneratedSchema(committed, generated)).toEqual({ same: true });
  });

  it('스키마의 필드 하나가 바뀌면 처음 다른 줄을 보고한다', async () => {
    const committed = await generate(documentWith('string'));
    const generated = await generate(documentWith('integer'));
    const result = compareGeneratedSchema(committed, generated);
    expect(result).toMatchObject({ same: false, committed: expect.stringContaining('login_id: string;') });
    expect(result).toMatchObject({ generated: expect.stringContaining('login_id: number;') });
    if (result.same) throw new Error('다름을 보고해야 한다');
    expect(committed.split('\n')[result.line - 1]).toBe(result.committed);

    const message = describeSchemaMismatch(result, 'src/api/generated/schema.ts');
    expect(message).toContain(`(${result.line}행)`);
    expect(message).toContain('npm run api:export');
    expect(message).toContain('npm run api:types');
  });

  it('줄바꿈(CRLF·LF) 차이는 무시한다', () => {
    expect(compareGeneratedSchema('a\r\nb\r\n', 'a\nb\n')).toEqual({ same: true });
  });

  it('한쪽이 더 길면 끝난 쪽을 null로 보고한다', () => {
    expect(compareGeneratedSchema('a\n', 'a\nb\n')).toEqual({ same: false, line: 2, committed: '', generated: 'b' });
    expect(compareGeneratedSchema('a', 'a\nb')).toEqual({ same: false, line: 2, committed: null, generated: 'b' });
  });

  it('같으면 안내문이 비어 있다', () => {
    expect(describeSchemaMismatch({ same: true }, 'x')).toBe('');
  });
});
