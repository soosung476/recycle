import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_PATHS, DASHBOARD_PATHS } from '../api/config';
import { mockDb } from '../mocks/db';
import { mockSuperAdmin, mockUser } from '../mocks/fixtures';
import { apiUrl } from '../mocks/handlers';
import { server } from '../mocks/server';
import { FIRST_LOAD_TIMEOUT_MS } from '../test/dashboard';
import { renderApp, waitForPath } from '../test/renderApp';

const CHANGE_REQUIRED = '/password/change-required';

/** 임시 비밀번호 회원이 허용 목록 밖 보호 API를 부를 때 서버가 주는 응답 */
function passwordChangeRequired() {
  return HttpResponse.json(
    { code: 'PASSWORD_CHANGE_REQUIRED', message: '비밀번호를 변경해야 합니다.' },
    { status: 403 },
  );
}

function expectNoSidebar() {
  expect(screen.queryByRole('navigation', { name: '주 메뉴' })).not.toBeInTheDocument();
  expect(document.querySelector('.sidebar')).toBeNull();
}

/** 강제 변경 화면 이동 뒤 권한 재조회 등 늦은 요청이 생길 시간을 준다. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe('보호 API 403 PASSWORD_CHANGE_REQUIRED → 강제 비밀번호 변경 화면(R-1)', () => {
  it('사용자 영역: 대시보드 조회가 이 403이면 강제 변경 화면(사이드바 없음)으로 가고 권한을 다시 받지 않는다', async () => {
    server.use(
      http.get(apiUrl(DASHBOARD_PATHS.user.filters), () => {
        mockDb.recordCall('dashboard:filters');
        return passwordChangeRequired();
      }),
    );
    mockDb.signIn(mockUser);
    const { router, store } = renderApp('/dashboard');

    await waitForPath(router, CHANGE_REQUIRED);
    expect(
      await screen.findByRole('heading', { name: '새 비밀번호 설정' }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    expectNoSidebar();
    expect(mockDb.callCount('dashboard:filters')).toBeGreaterThanOrEqual(1);
    expect(store.getState().auth).toMatchObject({
      status: 'authenticated',
      user: { login_id: mockUser.user.login_id, must_change_password: true },
      menus: [],
    });

    await settle();
    // 앱 시작 때 1회뿐이다(G7 재조회 없음).
    expect(mockDb.callCount('permissions')).toBe(1);
    expect(router.state.location.pathname).toBe(CHANGE_REQUIRED);
  });

  it('관리자 영역: 내 정보 조회가 이 403이면 강제 변경 화면(사이드바 없음)으로 가고 권한을 다시 받지 않는다', async () => {
    server.use(
      http.get(apiUrl(ACCOUNT_PATHS.profile), () => {
        mockDb.recordCall('profile');
        return passwordChangeRequired();
      }),
    );
    mockDb.signIn(mockSuperAdmin);
    const { router, store } = renderApp('/admin/me');

    await waitForPath(router, CHANGE_REQUIRED);
    expect(await screen.findByRole('heading', { name: '새 비밀번호 설정' })).toBeInTheDocument();
    expectNoSidebar();
    expect(mockDb.callCount('profile')).toBe(1);
    expect(store.getState().auth.user?.must_change_password).toBe(true);

    await settle();
    expect(mockDb.callCount('permissions')).toBe(1);
    expect(router.state.location.pathname).toBe(CHANGE_REQUIRED);
  });

  it('같은 403이라도 code가 FORBIDDEN이면 강제 변경 화면으로 가지 않고 권한을 다시 받는다(G7 유지)', async () => {
    server.use(
      http.get(apiUrl(ACCOUNT_PATHS.profile), () =>
        HttpResponse.json({ code: 'FORBIDDEN', message: '권한이 없습니다.' }, { status: 403 }),
      ),
    );
    mockDb.signIn(mockSuperAdmin);
    const { router, store } = renderApp('/admin/me');

    await screen.findByRole('alert');
    await settle();
    expect(mockDb.callCount('permissions')).toBe(2);
    expect(router.state.location.pathname).toBe('/admin/me');
    expect(store.getState().auth.user?.must_change_password).toBe(false);
  });
});
