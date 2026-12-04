/**
 * 백엔드 openapi 문서를 frontend/openapi.json(커밋 스냅숏)으로 내보낸다(`npm run api:export`).
 *
 * 서버를 띄우지 않고 `../backend`에서 `uv run python`으로 `app.factory.create_app().openapi()`를 읽는다.
 * 셸 인용에 의존하지 않도록 인자 배열로 실행하고, 쓸 경로는 파이썬 인자로 넘긴다.
 * 형식: UTF-8, ensure_ascii=False, 들여쓰기 2, 끝 줄바꿈.
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = resolve(frontendDir, '../backend');
const outputPath = resolve(frontendDir, 'openapi.json');

const PYTHON = [
  'import json, sys',
  'from app.factory import create_app',
  'doc = create_app().openapi()',
  "with open(sys.argv[1], 'w', encoding='utf-8', newline='\\n') as f:",
  '    json.dump(doc, f, ensure_ascii=False, indent=2)',
  "    f.write('\\n')",
].join('\n');

const result = spawnSync('uv', ['run', 'python', '-c', PYTHON, outputPath], {
  cwd: backendDir,
  stdio: 'inherit',
});

if (result.error) {
  console.error(`uv를 실행하지 못했습니다: ${result.error.message}`);
  process.exitCode = 1;
} else if (result.status !== 0) {
  console.error(`openapi 내보내기가 실패했습니다(종료 코드 ${result.status}).`);
  process.exitCode = result.status ?? 1;
} else {
  console.info(`backend create_app().openapi() → ${outputPath}`);
}
