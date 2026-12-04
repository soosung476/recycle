/**
 * openapi.json → src/api/generated/schema.ts 생성(`write`)과 최신 여부 검사(`check`).
 *
 *   node scripts/apiTypes.ts write   # npm run api:types
 *   node scripts/apiTypes.ts check   # npm run api:check (백엔드·uv 없이 동작)
 *
 * 두 모드 모두 같은 openapi-typescript CLI·인자로 생성해 결과가 같다.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  checkInputs,
  compareGeneratedSchema,
  describeSchemaMismatch,
  OPENAPI_TS_FLAGS,
} from './apiTypesDiff.ts';

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const openapiPath = 'openapi.json';
const schemaPath = 'src/api/generated/schema.ts';

function generate(): string {
  const require = createRequire(import.meta.url);
  const packageJson = require.resolve('openapi-typescript/package.json');
  const cli = resolve(dirname(packageJson), 'bin/cli.js');
  // 출력 파일 없이 실행하면 생성 결과를 표준 출력으로만 쓴다(CLI가 파일에 쓰는 내용과 같다).
  const result = spawnSync(process.execPath, [cli, openapiPath, ...OPENAPI_TS_FLAGS], {
    cwd: frontendDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    throw new Error(`openapi-typescript가 실패했습니다(종료 코드 ${result.status}).`);
  }
  return result.stdout;
}

/** frontend/ 기준 상대 경로의 파일 내용. 없거나 읽을 수 없으면 null이다. */
function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(resolve(frontendDir, path), 'utf8');
  } catch {
    return null;
  }
}

function main(mode: string | undefined): number {
  if (mode === 'write') {
    const output = resolve(frontendDir, schemaPath);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, generate(), 'utf8');
    console.info(`${openapiPath} → ${schemaPath}`);
    return 0;
  }
  if (mode === 'check') {
    const inputs = checkInputs(
      { openapi: readTextOrNull(openapiPath), schema: readTextOrNull(schemaPath) },
      { openapiPath, schemaPath },
    );
    if (!inputs.proceed) {
      console.error(inputs.message);
      return 1;
    }
    const result = compareGeneratedSchema(inputs.committed, generate());
    if (result.same) {
      console.info(`${schemaPath}가 ${openapiPath}에서 생성한 결과와 같습니다.`);
      return 0;
    }
    console.error(describeSchemaMismatch(result, schemaPath));
    return 1;
  }
  console.error('사용법: node scripts/apiTypes.ts <write|check>');
  return 2;
}

process.exitCode = main(process.argv[2]);
