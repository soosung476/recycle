import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { mockDb } from '../mocks/db';
import { server } from '../mocks/server';

// jsdom은 window.scrollTo를 구현하지 않아 부르면 'Not implemented' 오류를 찍는다. 아무 일도 하지 않는 함수로 둔다.
// 스크롤 위치를 확인하는 테스트는 vi.spyOn(window, 'scrollTo')로 호출을 따로 본다.
window.scrollTo = () => undefined;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  mockDb.reset();
});

afterAll(() => {
  server.close();
});
