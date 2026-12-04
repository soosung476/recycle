import { http, HttpResponse } from 'msw';
import { api } from '../api/api';
import { mockDb } from '../mocks/db';
import { apiUrl } from '../mocks/handlers';

/** 테스트 전용 보호 API. 실제 화면 API(S2~)가 생기기 전 401·403 처리를 확인하는 데 쓴다. */
export const probeApi = api.injectEndpoints({
  endpoints: (build) => ({
    probe: build.query<{ name: string }, string>({
      query: (name) => `/api/v1/test/probe/${name}`,
    }),
  }),
});

/** 세션이 유효하면 200, 아니면 401을 주는 보호 API 핸들러 */
export const protectedProbeHandler = http.get(apiUrl('/api/v1/test/probe/:name'), ({ params }) => {
  const name = String(params.name);
  mockDb.recordCall(`probe:${name}`);
  if (!mockDb.currentSession()) {
    return HttpResponse.json({ code: 'UNAUTHORIZED', message: '로그인이 필요합니다.' }, { status: 401 });
  }
  return HttpResponse.json({ name });
});

/** 항상 403을 주는 보호 API 핸들러 */
export const forbiddenProbeHandler = http.get(apiUrl('/api/v1/test/probe/:name'), ({ params }) => {
  mockDb.recordCall(`probe:${String(params.name)}`);
  return HttpResponse.json({ code: 'FORBIDDEN', message: '권한이 없습니다.' }, { status: 403 });
});
