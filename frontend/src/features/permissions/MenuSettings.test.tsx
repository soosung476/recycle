import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_MENU_SETTINGS_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { MOCK_MENU_SEEDS, mockPermissions } from '../../mocks/permissionsData';
import { server } from '../../mocks/server';
import {
  LONG_TEST_TIMEOUT_MS,
  menuUpdateBodies,
  openPermissions,
  relaxPermissionsAsyncTimeout,
  settle,
  sidebar,
} from '../../test/permissions';
import { fieldErrorOf } from '../../test/renderApp';
import { MENU_CREATION_ORDER } from './permissionsApi';

relaxPermissionsAsyncTimeout();

const patchUrls: string[] = [];
server.events.on('request:start', ({ request }) => {
  if (request.method === 'PATCH') patchUrls.push(new URL(request.url).pathname);
});
afterEach(() => {
  patchUrls.length = 0;
});

async function openMenus() {
  const app = await openPermissions(mockSuperAdmin, '?tab=menus');
  const userArea = await screen.findByRole('region', { name: '사용자 영역' });
  const adminArea = screen.getByRole('region', { name: '관리자 영역' });
  return { ...app, userArea, adminArea };
}

function rowNames(area: HTMLElement): string[] {
  return Array.from(area.querySelectorAll('tbody tr[data-menu-key]'), (row) => row.getAttribute('data-menu-key') ?? '');
}

const permissionsCalls = () => mockDb.callCount('permissions');

describe('메뉴 설정(AC-10)', () => {
  it('사용자 영역·관리자 영역 순서로 메뉴 19개, 고정 메뉴의 활성 체크는 disabled·고정 표시, 바뀐 것이 없으면 저장 비활성', async () => {
    const { userArea, adminArea } = await openMenus();
    expect(userArea.compareDocumentPosition(adminArea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rowNames(userArea)).toEqual(['user_analysis', 'dashboard', 'bins', 'user_account', 'my_profile', 'my_password']);
    expect(rowNames(adminArea)).toEqual([
      'admin_analysis',
      'admin_dashboard',
      'admin_bins',
      'admin_operations',
      'admin_requests',
      'admin_results',
      'admin_raw_data',
      'admin_system',
      'admin_members',
      'admin_permissions',
      'admin_account',
      'admin_my_profile',
      'admin_my_password',
    ]);
    const disabled = [...within(userArea).getAllByRole('checkbox'), ...within(adminArea).getAllByRole('checkbox')]
      .filter((box) => (box as HTMLInputElement).disabled)
      .map((box) => box.getAttribute('aria-label'));
    expect(disabled).toEqual(['내 계정 활성', '내 정보 활성', '비밀번호 변경 활성', '내 계정 활성', '내 정보 활성', '비밀번호 변경 활성']);
    expect(within(adminArea).getAllByText('고정')).toHaveLength(3);
    for (const button of within(adminArea).getAllByRole('button', { name: /저장$/ })) expect(button).toBeDisabled();
  });

  it(
    '관리자 수거함 이름을 바꾸면 PATCH admin_bins 본문이 {name}뿐이고, 내 메뉴를 다시 받아 사이드바에 새 이름이 보인다',
    async () => {
      const { user, adminArea } = await openMenus();
      const name = within(adminArea).getByRole('textbox', { name: '수거함 이름' });
      const save = within(adminArea).getByRole('button', { name: '수거함 저장' });
      // 앞뒤 공백만 바꾸면 바뀐 것이 없다.
      await user.type(name, '  ');
      expect(save).toBeDisabled();
      await user.clear(name);
      await user.type(name, ' 수거함 목록 ');
      expect(save).toBeEnabled();
      const before = permissionsCalls();
      await user.click(save);

      await waitFor(() => expect(menuUpdateBodies()).toEqual([{ name: '수거함 목록' }]));
      expect(patchUrls).toEqual(['/api/v1/admin/menus/admin_bins']);
      expect(await screen.findByRole('status')).toHaveTextContent('메뉴 설정을 저장했습니다.');
      await waitFor(() => expect(permissionsCalls()).toBeGreaterThan(before));
      await waitFor(() => expect(within(sidebar()).getByRole('link', { name: '수거함 목록' })).toBeInTheDocument());
      expect(await within(adminArea).findByRole('textbox', { name: '수거함 목록 이름' })).toHaveValue('수거함 목록');
      await waitFor(() => expect(within(adminArea).getByRole('button', { name: '수거함 목록 저장' })).toBeDisabled());
      expect(mockPermissions.menu('admin_bins')?.name).toBe('수거함 목록');
      // 역할별 권한·이력도 새 이름을 쓴다.
      await user.click(screen.getByRole('tab', { name: '권한 이력' }));
      expect(await screen.findByText('이름: 수거함 → 수거함 목록')).toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('저장에 성공하면 트리를 다시 받기 전에도 그 행이 저장한 값을 기준으로 삼아 저장 버튼이 다시 켜지지 않는다', async () => {
    let treeCalls = 0;
    let releaseTree: () => void = () => {};
    const treeHeld = new Promise<void>((resolve) => {
      releaseTree = resolve;
    });
    // 첫 조회는 그대로 두고, 저장 뒤 다시 받는 트리 응답은 테스트가 풀 때까지 붙잡는다.
    server.use(
      http.get(apiUrl(ADMIN_MENU_SETTINGS_PATHS.tree), async () => {
        treeCalls += 1;
        if (treeCalls > 1) await treeHeld;
        return undefined;
      }),
    );
    try {
      const { user, adminArea } = await openMenus();
      const name = within(adminArea).getByRole('textbox', { name: '수거함 이름' });
      await user.clear(name);
      await user.type(name, '수거함 목록');
      await user.click(within(adminArea).getByRole('button', { name: '수거함 저장' }));
      await waitFor(() => expect(menuUpdateBodies()).toEqual([{ name: '수거함 목록' }]));
      await waitFor(() => expect(treeCalls).toBeGreaterThan(1));
      // 트리 응답이 아직 오지 않았어도 행 이름·기준값이 바뀌어 있다.
      const renamed = await within(adminArea).findByRole('textbox', { name: '수거함 목록 이름' });
      expect(renamed).toHaveValue('수거함 목록');
      expect(within(adminArea).getByRole('button', { name: '수거함 목록 저장' })).toBeDisabled();
      expect(treeCalls).toBe(2);
    } finally {
      releaseTree();
    }
    await settle();
  });

  it('순서를 형제보다 앞으로 바꿔 저장하면 트리를 다시 받기 전에도 그 행이 형제들 사이 새 자리에 보인다', async () => {
    let treeCalls = 0;
    let releaseTree: () => void = () => {};
    const treeHeld = new Promise<void>((resolve) => {
      releaseTree = resolve;
    });
    // 첫 조회는 그대로 두고, 저장 뒤 다시 받는 트리 응답은 테스트가 풀 때까지 붙잡는다.
    server.use(
      http.get(apiUrl(ADMIN_MENU_SETTINGS_PATHS.tree), async () => {
        treeCalls += 1;
        if (treeCalls > 1) await treeHeld;
        return undefined;
      }),
    );
    try {
      const { user, adminArea } = await openMenus();
      const operations = ['admin_operations', 'admin_requests', 'admin_results', 'admin_raw_data'];
      expect(rowNames(adminArea).slice(3, 7)).toEqual(operations);

      // 별도 데이터 관리(순서 3)를 0으로 바꿔 형제(조치 요청 관리 1, 전처리 결과 관리 2)보다 앞에 둔다.
      const order = within(adminArea).getByRole('textbox', { name: '별도 데이터 관리 순서' });
      await user.clear(order);
      await user.type(order, '0');
      await user.click(within(adminArea).getByRole('button', { name: '별도 데이터 관리 저장' }));
      await waitFor(() => expect(menuUpdateBodies()).toEqual([{ sort_order: 0 }]));
      await waitFor(() => expect(treeCalls).toBeGreaterThan(1));

      // 트리 응답이 아직 오지 않았어도 형제들 사이 새 자리(같은 부모의 첫 자리)에 보인다.
      await waitFor(() =>
        expect(rowNames(adminArea).slice(3, 7)).toEqual([
          'admin_operations',
          'admin_raw_data',
          'admin_requests',
          'admin_results',
        ]),
      );
      expect(within(adminArea).getByRole('textbox', { name: '별도 데이터 관리 순서' })).toHaveValue('0');
      // 다른 부모의 행은 움직이지 않는다.
      expect(rowNames(adminArea).slice(0, 3)).toEqual(['admin_analysis', 'admin_dashboard', 'admin_bins']);
      expect(rowNames(adminArea).slice(7)).toEqual([
        'admin_system',
        'admin_members',
        'admin_permissions',
        'admin_account',
        'admin_my_profile',
        'admin_my_password',
      ]);
      expect(treeCalls).toBe(2);
    } finally {
      releaseTree();
    }
    await settle();
  });

  it.each([
    {
      // 별도 데이터 관리(0)를 조치 요청 관리와 같은 1로: 지금 자리(앞)가 아니라 id 순서(조치 요청 관리 먼저)로 놓는다.
      seed: { key: 'admin_raw_data', sort_order: 0 },
      before: ['admin_operations', 'admin_raw_data', 'admin_requests', 'admin_results'],
      save: { label: '별도 데이터 관리', sort_order: 1 },
      after: ['admin_operations', 'admin_requests', 'admin_raw_data', 'admin_results'],
    },
    {
      // 조치 요청 관리(5)를 별도 데이터 관리와 같은 3으로: 지금 자리(뒤)가 아니라 id 순서(조치 요청 관리 먼저)로 놓는다.
      seed: { key: 'admin_requests', sort_order: 5 },
      before: ['admin_operations', 'admin_results', 'admin_raw_data', 'admin_requests'],
      save: { label: '조치 요청 관리', sort_order: 3 },
      after: ['admin_operations', 'admin_results', 'admin_requests', 'admin_raw_data'],
    },
  ])(
    '같은 부모 아래 sort_order가 같아지도록 저장하면 트리를 다시 받기 전에도 두 행이 메뉴 id 오름차순(백엔드 순서)이다: $save.label',
    async ({ seed, before, save, after }) => {
      mockPermissions.updateMenu(seed.key, { sort_order: seed.sort_order });
      let treeCalls = 0;
      let releaseTree: () => void = () => {};
      const treeHeld = new Promise<void>((resolve) => {
        releaseTree = resolve;
      });
      // 첫 조회는 그대로 두고, 저장 뒤 다시 받는 트리 응답은 테스트가 풀 때까지 붙잡는다.
      server.use(
        http.get(apiUrl(ADMIN_MENU_SETTINGS_PATHS.tree), async () => {
          treeCalls += 1;
          if (treeCalls > 1) await treeHeld;
          return undefined;
        }),
      );
      const { user, adminArea } = await openMenus();
      try {
        expect(rowNames(adminArea).slice(3, 7)).toEqual(before);

        const order = within(adminArea).getByRole('textbox', { name: `${save.label} 순서` });
        await user.clear(order);
        await user.type(order, String(save.sort_order));
        await user.click(within(adminArea).getByRole('button', { name: `${save.label} 저장` }));
        await waitFor(() => expect(menuUpdateBodies()).toEqual([{ sort_order: save.sort_order }]));
        await waitFor(() => expect(treeCalls).toBeGreaterThan(1));

        // 트리 응답이 아직 오지 않았어도 id 순서다.
        await waitFor(() => expect(rowNames(adminArea).slice(3, 7)).toEqual(after));
        expect(treeCalls).toBe(2);
      } finally {
        releaseTree();
      }
      await settle();
      // 다시 받은 트리(목은 백엔드와 같이 sort_order, 같으면 만든 순서로 정렬)도 같은 순서다.
      await waitFor(() => expect(rowNames(adminArea).slice(3, 7)).toEqual(after));
    },
  );

  it('정렬 2차 기준인 메뉴를 만든 순서는 목의 메뉴 시드(백엔드 MENU_SPECS 순서)와 같다', () => {
    expect(MENU_CREATION_ORDER).toEqual(MOCK_MENU_SEEDS.map((seed) => seed.key));
  });

  it('순서·활성은 바뀐 항목만 보내고, 하위 메뉴를 비활성으로 저장하면 사이드바에서 사라진다', async () => {
    const { user, adminArea } = await openMenus();
    expect(within(sidebar()).getByRole('link', { name: '별도 데이터 관리' })).toBeInTheDocument();
    await user.click(within(adminArea).getByRole('checkbox', { name: '별도 데이터 관리 활성' }));
    await user.click(within(adminArea).getByRole('button', { name: '별도 데이터 관리 저장' }));
    await waitFor(() => expect(menuUpdateBodies()).toEqual([{ is_active: false }]));
    await waitFor(() =>
      expect(within(sidebar()).queryByRole('link', { name: '별도 데이터 관리' })).not.toBeInTheDocument(),
    );
    expect(within(adminArea).getByRole('checkbox', { name: '별도 데이터 관리 활성' })).not.toBeChecked();

    const order = within(adminArea).getByRole('textbox', { name: '회원 관리 순서' });
    await user.clear(order);
    await user.type(order, '5');
    await user.click(within(adminArea).getByRole('button', { name: '회원 관리 저장' }));
    await waitFor(() => expect(menuUpdateBodies().at(-1)).toEqual({ sort_order: 5 }));
    // 권한·메뉴 관리(순서 2)가 회원 관리(순서 5)보다 먼저 보인다.
    await waitFor(() => {
      const links = within(sidebar()).getAllByRole('link').map((link) => link.textContent);
      expect(links.indexOf('권한·메뉴 관리')).toBeLessThan(links.indexOf('회원 관리'));
    });
  });

  it('이름을 공백만 입력하거나 순서가 정수가 아니면 요청 없이 입력란 오류다', async () => {
    const { user, adminArea } = await openMenus();
    const name = within(adminArea).getByRole('textbox', { name: '대시보드 이름' });
    await user.clear(name);
    await user.type(name, '   ');
    await user.click(within(adminArea).getByRole('button', { name: '대시보드 저장' }));
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(name)).toHaveTextContent('메뉴 이름을 입력하세요.');
    expect(name).toHaveFocus();

    const order = within(adminArea).getByRole('textbox', { name: '운영 순서' });
    await user.clear(order);
    await user.type(order, '-1');
    await user.click(within(adminArea).getByRole('button', { name: '운영 저장' }));
    expect(fieldErrorOf(order)).toHaveTextContent('순서는 0 이상의 정수로 입력하세요.');
    await settle();
    expect(menuUpdateBodies()).toEqual([]);
  });

  it('서버 400 field: name은 그 입력란에, MENU_FIXED(field is_active)는 활성 체크 옆에 보인다', async () => {
    let response = HttpResponse.json(
      { code: 'VALIDATION_ERROR', message: '메뉴 이름은 50자 이하로 입력하세요.', field: 'name' },
      { status: 400 },
    );
    server.use(http.patch(apiUrl(ADMIN_MENU_SETTINGS_PATHS.menu('admin_dashboard')), () => response.clone()));
    const { user, adminArea } = await openMenus();
    const name = within(adminArea).getByRole('textbox', { name: '대시보드 이름' });
    await user.type(name, '!');
    await user.click(within(adminArea).getByRole('button', { name: '대시보드 저장' }));
    await waitFor(() => expect(fieldErrorOf(name)).toHaveTextContent('메뉴 이름은 50자 이하로 입력하세요.'));

    response = HttpResponse.json(
      { code: 'MENU_FIXED', message: '고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다.', field: 'is_active' },
      { status: 400 },
    );
    await user.clear(name);
    await user.type(name, '대시보드');
    const active = within(adminArea).getByRole('checkbox', { name: '대시보드 활성' });
    await user.click(active);
    await user.click(within(adminArea).getByRole('button', { name: '대시보드 저장' }));
    await waitFor(() => expect(fieldErrorOf(active)).toHaveTextContent('고정 메뉴는 권한을 바꾸거나 비활성화할 수 없습니다.'));
    expect(fieldErrorOf(name)).toBeNull();
  });

  it('404면 다시 조회 안내를 보이고 트리를 다시 받는다', async () => {
    server.use(
      http.patch(apiUrl(ADMIN_MENU_SETTINGS_PATHS.menu('bins')), () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: '메뉴를 찾을 수 없습니다.' }, { status: 404 }),
      ),
    );
    const { user, userArea } = await openMenus();
    const trees = mockDb.callCount('admin-menus:tree');
    const name = within(userArea).getByRole('textbox', { name: '수거함 이름' });
    await user.type(name, '2');
    await user.click(within(userArea).getByRole('button', { name: '수거함 저장' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('메뉴를 찾을 수 없습니다. 다시 조회했습니다.');
    await waitFor(() => expect(mockDb.callCount('admin-menus:tree')).toBeGreaterThan(trees));
  });
});
