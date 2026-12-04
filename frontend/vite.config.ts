import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * MSW 서비스 워커(public/mockServiceWorker.js)는 개발 서버 전용이다.
 * public/ 파일은 빌드 산출물로 그대로 복사되므로 프로덕션 빌드가 끝나면 지운다.
 */
function excludeMockServiceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'exclude-mock-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async closeBundle() {
      await rm(resolve(outDir, 'mockServiceWorker.js'), { force: true });
    },
  };
}

export default defineConfig({
  plugins: [react(), excludeMockServiceWorker()],
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    // 색 토큰 테스트가 global.css 원문(?raw)을 읽는다. 그 밖의 CSS는 테스트에서 처리하지 않는다(기본값).
    css: { include: [/src\/styles\/global\.css/] },
    restoreMocks: true,
    unstubGlobals: true,
  },
});
