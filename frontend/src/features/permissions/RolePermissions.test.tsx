import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_PERMISSION_PATHS, AUTH_PATHS } from '../../api/config';
import type { MenuNode } from '../../api/types';
import { mockDb } from '../../mocks/db';
import { mockAdmin, mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { mockPermissions } from '../../mocks/permissionsData';
import { changePermission } from '../../mocks/permissionsMock';
import { server } from '../../mocks/server';
import {
  chooseRole,
  LONG_TEST_TIMEOUT_MS,
  openPermissions,
  permissionBodies,
  permissionCalls,
  relaxPermissionsAsyncTimeout,
  tableRows,
  waitForListShown,
  withPermissionActions,
} from '../../test/permissions';

relaxPermissionsAsyncTimeout();

const requestUrls: string[] = [];
function recordUrl({ request }: { request: Request }) {
  if (request.method === 'PUT') requestUrls.push(new URL(request.url).pathname);
}
server.events.on('request:start', recordUrl);
afterEach(() => {
  requestUrls.length = 0;
});

function checkboxes(container: HTMLElement): HTMLInputElement[] {
  return within(container).getAllByRole('checkbox') as HTMLInputElement[];
}

const DASH = '—';

describe('역할별 권한 표(AC-3)', () => {
  it('사용자 역할: 대시보드·수거함·내 정보·비밀번호 변경 행, 수거함은 조회·등록만 체크박스, 내 계정 하위는 고정·disabled', async () => {
    const { user } = await openPermissions(mockSuperAdmin);
    // 관리 가능 표시(색+텍스트): 최고관리자는 하위 세 역할을 관리한다.
    const picker = await screen.findByRole('group', { name: '역할' });
    expect(within(picker).getAllByText('관리 가능')).toHaveLength(3);
    expect(within(picker).getAllByText('관리 가능')[0].closest('.status-badge')).toHaveAttribute('data-tone', 'normal');

    const card = await chooseRole(user, 'user');
    expect(
      within(card).getByText('메뉴 접근을 회수하면 실행권이 남아 있어도 메뉴와 관련 API를 쓸 수 없습니다', { exact: false }),
    ).toBeInTheDocument();
    const rows = tableRows(card);
    expect(rows.map((row) => row[0])).toEqual(['분석', '대시보드', '수거함', '내 계정 고정', '내 정보 고정', '비밀번호 변경 고정']);
    expect(rows[2]).toEqual(['수거함', '', '', '', DASH, DASH, DASH, DASH, DASH]);
    expect(within(card).getByRole('checkbox', { name: '수거함 메뉴 접근' })).toBeChecked();
    expect(within(card).getByRole('checkbox', { name: '수거함 조회' })).toBeChecked();
    expect(within(card).getByRole('checkbox', { name: '수거함 등록' })).toBeEnabled();
    expect(within(card).queryByRole('checkbox', { name: '수거함 수정' })).not.toBeInTheDocument();
    for (const name of ['내 정보 메뉴 접근', '비밀번호 변경 메뉴 접근']) {
      const fixed = within(card).getByRole('checkbox', { name });
      expect(fixed).toBeChecked();
      expect(fixed).toBeDisabled();
    }
    expect(rows[4].slice(2)).toEqual(Array(7).fill(DASH));

    const superCard = await chooseRole(user, 'super_admin');
    const boxes = checkboxes(superCard);
    expect(boxes.length).toBeGreaterThan(20);
    expect(boxes.every((box) => box.disabled)).toBe(true);
  });

  it('비활성 메뉴는 비활성 표시가 색+텍스트로 보인다', async () => {
    mockPermissions.updateMenu('admin_raw_data', { is_active: false });
    const { user } = await openPermissions(mockSuperAdmin);
    const card = await chooseRole(user, 'admin');
    const row = tableRows(card).find((cells) => cells[0].startsWith('별도 데이터 관리'));
    expect(row?.[0]).toBe('별도 데이터 관리 비활성');
    expect(within(card).getByText('비활성').closest('.status-badge')).toHaveAttribute('data-tone', 'warning');
  });
});

describe('권한 변경(AC-4)', () => {
  it(
    '수거함 등록을 해제하면 PUT …/user/menus/bins/actions/create {granted:false}가 한 번, 요청 중 disabled, 성공 뒤 해제·이력 첫 행·내 메뉴 반영',
    async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.use(
        http.put(apiUrl(ADMIN_PERMISSION_PATHS.action('user', 'bins', 'create')), async ({ request }) => {
          const body = await request.json();
          mockDb.recordCall('admin-permissions:action', body);
          await gate;
          const account = mockDb.currentAccount();
          if (!account) return HttpResponse.json({ code: 'UNAUTHORIZED', message: '' }, { status: 401 });
          const outcome = changePermission(account, 'user', 'bins', 'create', body);
          return outcome.ok
            ? HttpResponse.json(outcome.data)
            : HttpResponse.json(outcome.body, { status: outcome.status });
        }),
      );
      const { user } = await openPermissions(mockSuperAdmin);
      const card = await chooseRole(user, 'user');
      const create = within(card).getByRole('checkbox', { name: '수거함 등록' });
      expect(create).toBeChecked();
      await user.click(create);

      await waitFor(() => expect(permissionBodies('action')).toEqual([{ granted: false }]));
      expect(create).toBeDisabled();
      expect(create).not.toBeChecked();
      // 다른 칸은 잠그지 않는다.
      expect(within(card).getByRole('checkbox', { name: '수거함 조회' })).toBeEnabled();
      release();

      await waitFor(() => expect(create).toBeEnabled());
      expect(create).not.toBeChecked();
      expect(await within(card).findByRole('status')).toHaveTextContent('사용자 · 수거함 등록 권한을 회수했습니다.');
      expect(requestUrls).toEqual(['/api/v1/admin/permissions/roles/user/menus/bins/actions/create']);
      expect(permissionBodies('action')).toHaveLength(1);

      await user.click(screen.getByRole('tab', { name: '권한 이력' }));
      const history = await waitForListShown('권한 이력 목록');
      expect(tableRows(history)[0]).toEqual([
        expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/),
        '권한',
        '사용자',
        '수거함',
        '등록',
        '회수',
        '권한: 부여 → 회수',
        '목업 최고관리자(mock-superadmin)',
      ]);

      mockDb.signIn(mockUser);
      const response = await fetch(apiUrl(AUTH_PATHS.permissions));
      const menus = ((await response.json()) as { menus: MenuNode[] }).menus;
      const bins = menus.flatMap((menu) => menu.children).find((menu) => menu.key === 'bins');
      expect(bins?.actions).toEqual(['read']);
    },
    LONG_TEST_TIMEOUT_MS,
  );
});

describe('일반 관리자의 위임 범위와 실패 처리(AC-5)', () => {
  it('사용자 역할의 칸은 바꿀 수 있고(고정 제외), 일반 관리자·중간관리자·최고관리자 역할은 모두 disabled다', async () => {
    const { user } = await openPermissions(mockAdmin);
    const picker = await screen.findByRole('group', { name: '역할' });
    expect(within(picker).getAllByText('관리 가능')).toHaveLength(1);
    const card = await chooseRole(user, 'user');
    const enabled = checkboxes(card)
      .filter((box) => !box.disabled)
      .map((box) => box.getAttribute('aria-label'));
    expect(enabled).toEqual(['대시보드 메뉴 접근', '대시보드 조회', '수거함 메뉴 접근', '수거함 조회', '수거함 등록']);
    for (const role of ['admin', 'mid_admin', 'super_admin'] as const) {
      const other = await chooseRole(user, role);
      expect(checkboxes(other).every((box) => box.disabled)).toBe(true);
    }
  });

  it(
    '서버가 403을 주면(위임이 꺼짐) 범위 밖 안내, 체크는 원래 값, 역할 목록·역할 권한을 다시 받아 그 칸이 잠긴다',
    async () => {
      const { user } = await openPermissions(mockAdmin);
      const card = await chooseRole(user, 'user');
      const delegation = mockPermissions.findDelegation('admin', 'user', 'bins', 'create');
      if (!delegation) throw new Error('시드 위임이 없습니다');
      mockPermissions.setDelegationActive(delegation.id, false, mockSuperAdmin.user.id, '2026-12-04 10:00:00');
      const rolesCalls = permissionCalls('roles');
      const roleCalls = permissionCalls('role');

      const create = within(card).getByRole('checkbox', { name: '수거함 등록' });
      await user.click(create);
      expect(await within(card).findByRole('alert')).toHaveTextContent('권한이 없거나 위임 범위 밖입니다');
      expect(create).toBeChecked();
      await waitFor(() => expect(create).toBeDisabled());
      expect(permissionCalls('roles')).toBeGreaterThan(rolesCalls);
      expect(permissionCalls('role')).toBeGreaterThan(roleCalls);
      expect(mockPermissions.isGranted('user', 'bins', 'create')).toBe(true);
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('409 CONCURRENT_UPDATE면 체크가 원래 값으로 돌아가고 다시 시도 안내가 보인다', async () => {
    server.use(
      http.put(apiUrl(ADMIN_PERMISSION_PATHS.action('user', 'bins', 'read')), () =>
        HttpResponse.json(
          { code: 'CONCURRENT_UPDATE', message: '다른 요청이 같은 정보를 동시에 바꾸고 있어 처리하지 못했습니다. 다시 시도하세요.' },
          { status: 409 },
        ),
      ),
    );
    const { user } = await openPermissions(mockAdmin);
    const card = await chooseRole(user, 'user');
    const read = within(card).getByRole('checkbox', { name: '수거함 조회' });
    await user.click(read);
    expect(await within(card).findByRole('alert')).toHaveTextContent('잠시 후 다시 시도해 주세요');
    expect(read).toBeChecked();
    expect(read).toBeEnabled();
  });

  it('400 구조 오류는 서버 문구를 보이고 체크를 되돌린다', async () => {
    server.use(
      http.put(apiUrl(ADMIN_PERMISSION_PATHS.access('user', 'dashboard')), () =>
        HttpResponse.json({ code: 'MENU_FIXED', message: '고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다.' }, { status: 400 }),
      ),
    );
    const { user } = await openPermissions(mockAdmin);
    const card = await chooseRole(user, 'user');
    const access = within(card).getByRole('checkbox', { name: '대시보드 메뉴 접근' });
    await user.click(access);
    expect(await within(card).findByRole('alert')).toHaveTextContent('고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다.');
    expect(access).toBeChecked();
  });
});

describe('요청자에게 update가 없을 때(AC-6)', () => {
  it(
    '체크박스가 모두 disabled이고 "조회 권한만 있습니다"가 보이며, 위임 추가·유효 변경 컨트롤이 없다. 조회는 된다',
    async () => {
      mockDb.setMenus('admin', withPermissionActions(mockDb.menusFor('admin'), ['read']));
      const { user } = await openPermissions(mockAdmin);
      expect(screen.getByText(/조회 권한만 있습니다/)).toBeInTheDocument();
      const card = await chooseRole(user, 'user');
      expect(checkboxes(card).every((box) => box.disabled)).toBe(true);
      expect(within(card).getByRole('checkbox', { name: '수거함 등록' })).toBeChecked();

      await user.click(screen.getByRole('tab', { name: '위임' }));
      const list = await waitForListShown('위임 목록');
      expect(tableRows(list).length).toBeGreaterThan(0);
      expect(screen.queryByRole('button', { name: '위임 추가' })).not.toBeInTheDocument();
      expect(within(list).queryByRole('button', { name: '무효로' })).not.toBeInTheDocument();
      expect(within(list).queryByRole('button', { name: '유효로' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: '권한 이력' }));
      const history = await waitForListShown('권한 이력 목록');
      expect(within(history).getByText('조건에 맞는 이력이 없습니다.')).toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );
});
