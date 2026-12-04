import { setupWorker } from 'msw/browser';
import { handlers } from './handlers';

/** 개발 서버 전용 MSW 워커. main.tsx가 개발 모드에서만 동적 import로 불러온다. */
export const worker = setupWorker(...handlers);
