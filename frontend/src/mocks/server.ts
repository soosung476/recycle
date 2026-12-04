import { setupServer } from 'msw/node';
import { handlers } from './handlers';

/** 테스트 전용 MSW 서버. 브라우저 워커와 같은 핸들러를 쓴다. */
export const server = setupServer(...handlers);
