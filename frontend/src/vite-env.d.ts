/// <reference types="vite/client" />

interface ViteTypeOptions {
  strictImportMetaEnv: unknown;
}

interface ImportMetaEnv {
  /** API 서버 기본 주소. 없으면 http://localhost:8000 */
  readonly VITE_API_BASE_URL?: string;
  /** 개발 서버에서 "false"이면 MSW 목 API를 끈다. */
  readonly VITE_API_MOCK?: string;
}
