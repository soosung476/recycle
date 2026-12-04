import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_PERMISSION_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { fieldErrorOf } from '../../test/renderApp';
import { mockAdmin, mockMidAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { mockPermissions } from '../../mocks/permissionsData';
import {
  LONG_TEST_TIMEOUT_MS,
  openPermissions,
  permissionBodies,
  region,
  relaxPermissionsAsyncTimeout,
  settle,
  tableRows,
  waitForListShown,
  withPermissionActions,
} from '../../test/permissions';

relaxPermissionsAsyncTimeout();

function optionTexts(select: HTMLElement): string[] {
  return Array.from((select as HTMLSelectElement).options, (option) => option.textContent ?? '');
}

function conditions(): HTMLElement {
  return region('위임 조회 조건');
}

async function openDelegations(account: Parameters<typeof openPermissions>[0]) {
  const app = await openPermissions(account, '?tab=delegations');
  const list = await waitForListShown('위임 목록');
  return { ...app, list };
}

describe('위임 검색(AC-7)', () => {
  it(
    '위임받는 역할=중간관리자, 유효로 검색하면 본문에 조건·page·size가 실리고 목록·총 건수·페이지 이동이 보인다',
    async () => {
      const { user, list } = await openDelegations(mockSuperAdmin);
      expect(permissionBodies('delegations:search')[0]).toEqual({
        grantee_role: null,
        target_role: null,
        menu_key: null,
        is_active: null,
        page: 1,
        size: 20,
      });
      expect(within(list).getByText('총 31건 중 1–20')).toBeInTheDocument();

      await user.selectOptions(within(conditions()).getByLabelText('위임받는 역할'), 'mid_admin');
      await user.selectOptions(within(conditions()).getByLabelText('유효 여부'), 'true');
      await user.click(within(conditions()).getByRole('button', { name: '검색' }));
      await waitFor(() =>
        expect(permissionBodies('delegations:search').at(-1)).toEqual({
          grantee_role: 'mid_admin',
          target_role: null,
          menu_key: null,
          is_active: true,
          page: 1,
          size: 20,
        }),
      );
      await waitFor(() => expect(within(list).getByText('총 26건 중 1–20')).toBeInTheDocument());
      const rows = tableRows(list);
      expect(rows).toHaveLength(20);
      expect(rows[0]).toEqual(['중간관리자', '일반 관리자', '대시보드', '메뉴 접근', '유효', '시스템', '2026-12-01 09:00:00', '무효로']);

      await user.click(within(list).getByRole('button', { name: '2쪽' }));
      await waitFor(() => expect(permissionBodies('delegations:search').at(-1)).toMatchObject({ page: 2, grantee_role: 'mid_admin' }));
      await waitFor(() => expect(within(list).getByText('총 26건 중 21–26')).toBeInTheDocument());
      expect(tableRows(list).every((row) => row[0] === '중간관리자')).toBe(true);
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it(
    '최고관리자가 위임을 무효로 바꾸면 화면 안 확인 단계와 K4 안내 뒤 PATCH {is_active:false}, 그 행이 무효로 보인다',
    async () => {
      const { user, list } = await openDelegations(mockSuperAdmin);
      const firstRow = () => within(list).getAllByRole('row')[1];
      await user.click(within(firstRow()).getByRole('button', { name: '무효로' }));

      const confirm = await screen.findByRole('group', { name: '위임 무효화 확인' });
      expect(confirm).toHaveTextContent('이미 바꾼 권한은 그대로 남습니다');
      expect(confirm).toHaveTextContent('중간관리자 → 일반 관리자 · 대시보드 · 메뉴 접근');
      await settle();
      expect(permissionBodies('delegations:update')).toEqual([]);

      await user.click(within(confirm).getByRole('button', { name: '무효로 바꾸기' }));
      await waitFor(() => expect(permissionBodies('delegations:update')).toEqual([{ is_active: false }]));
      await waitFor(() => expect(tableRows(list)[0][4]).toBe('무효'));
      expect(tableRows(list)[0][5]).toBe('목업 최고관리자(mock-superadmin)');
      expect(within(firstRow()).getByRole('button', { name: '유효로' })).toBeInTheDocument();
      expect(within(list).getByRole('status')).toHaveTextContent('위임을 무효로 바꿨습니다.');
      expect(screen.queryByRole('group', { name: '위임 무효화 확인' })).not.toBeInTheDocument();

      // 다시 유효로는 확인 없이 바로 보낸다.
      await user.click(within(firstRow()).getByRole('button', { name: '유효로' }));
      await waitFor(() => expect(permissionBodies('delegations:update').at(-1)).toEqual({ is_active: true }));
      await waitFor(() => expect(tableRows(list)[0][4]).toBe('유효'));
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('일반 관리자에게는 위임 추가·유효 변경 컨트롤이 없다', async () => {
    const { list } = await openDelegations(mockAdmin);
    expect(tableRows(list).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: '위임 추가' })).not.toBeInTheDocument();
    expect(within(list).queryByRole('button', { name: '무효로' })).not.toBeInTheDocument();
    expect(within(list).queryByRole('columnheader', { name: '변경' })).not.toBeInTheDocument();
  });

  it.each([
    ['중간관리자', mockMidAdmin],
    ['최고관리자', mockSuperAdmin],
  ])(
    '%s라도 권한·메뉴 관리 update가 없으면 위임 추가·유효 변경 컨트롤·변경 열이 없고 조회 권한 안내가 보인다(AC-6)',
    async (_name, account) => {
      mockDb.setMenus(account.user.role, withPermissionActions(mockDb.menusFor(account.user.role), ['read']));
      const { user } = await openPermissions(account);
      expect(await screen.findByText(/조회 권한만 있습니다/)).toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: '위임' }));
      const list = await waitForListShown('위임 목록');
      expect(tableRows(list).length).toBeGreaterThan(0);
      expect(screen.queryByRole('button', { name: '위임 추가' })).not.toBeInTheDocument();
      expect(within(list).queryByRole('button', { name: '무효로' })).not.toBeInTheDocument();
      expect(within(list).queryByRole('button', { name: '유효로' })).not.toBeInTheDocument();
      expect(within(list).queryByRole('columnheader', { name: '변경' })).not.toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it(
    '중간관리자에게는 서버가 늘 거절하는 행(위임받는 역할이 중간관리자)에 유효 변경 버튼이 없고, 일반 관리자 행에는 있다',
    async () => {
      const { user, list } = await openDelegations(mockMidAdmin);
      expect(within(list).getByRole('columnheader', { name: '변경' })).toBeInTheDocument();
      const firstRows = within(list).getAllByRole('row').slice(1);
      expect(tableRows(list)[0][0]).toBe('중간관리자');
      expect(within(firstRows[0]).queryByRole('button', { name: '무효로' })).not.toBeInTheDocument();

      await user.selectOptions(within(conditions()).getByLabelText('위임받는 역할'), 'admin');
      await user.click(within(conditions()).getByRole('button', { name: '검색' }));
      await waitFor(() => expect(tableRows(list).every((row) => row[0] === '일반 관리자')).toBe(true));
      const rows = within(list).getAllByRole('row').slice(1);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(within(row).getByRole('button', { name: /^(무효로|유효로)$/ })).toBeInTheDocument();
      }
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('메뉴 선택지를 불러오지 못하면 메뉴 조건 아래 안내가 보인다', async () => {
    server.use(
      http.get(apiUrl(ADMIN_PERMISSION_PATHS.role('user')), () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: '역할을 찾을 수 없습니다.' }, { status: 404 }),
      ),
    );
    await openDelegations(mockSuperAdmin);
    const menuSelect = within(conditions()).getByLabelText('메뉴');
    await waitFor(() => expect(menuSelect).toHaveAccessibleDescription(/메뉴 선택지를 불러오지 못했습니다/));
  });

  it('메뉴 조건 선택지는 역할 권한 메뉴 트리의 고정 아닌 하위 메뉴(영역별)다', async () => {
    await openDelegations(mockMidAdmin);
    const menu = within(conditions()).getByLabelText('메뉴');
    await waitFor(() => expect(optionTexts(menu)).toHaveLength(10));
    expect(optionTexts(menu)).toEqual([
      '전체',
      '대시보드',
      '수거함',
      '대시보드',
      '수거함',
      '조치 요청 관리',
      '전처리 결과 관리',
      '별도 데이터 관리',
      '회원 관리',
      '권한·메뉴 관리',
    ]);
    expect(Array.from(menu.querySelectorAll('optgroup'), (group) => group.label)).toEqual(['사용자 영역', '관리자 영역']);
  });
});

describe('위임 추가(AC-8)', () => {
  async function openForm(account: Parameters<typeof openPermissions>[0]) {
    const app = await openDelegations(account);
    await app.user.click(screen.getByRole('button', { name: '위임 추가' }));
    const form = await screen.findByRole('region', { name: '위임 추가' });
    return { ...app, form };
  }

  it(
    '선택지: 대상 역할은 위임받는 역할보다 낮은 역할, 메뉴는 대상 역할 영역의 고정 아닌 하위 메뉴, 범위는 메뉴 접근 + 사용 가능한 기능',
    async () => {
      const { user, form } = await openForm(mockSuperAdmin);
      const grantee = within(form).getByLabelText('위임받는 역할');
      const target = within(form).getByLabelText('대상 역할');
      const menu = within(form).getByLabelText('메뉴');
      const scope = within(form).getByLabelText('범위');
      expect(optionTexts(grantee)).toEqual(['선택', '중간관리자', '일반 관리자']);
      expect(target).toBeDisabled();

      await user.selectOptions(grantee, 'mid_admin');
      expect(optionTexts(target)).toEqual(['선택', '일반 관리자', '사용자']);
      await user.selectOptions(target, 'admin');
      await waitFor(() => expect(menu).toBeEnabled());
      expect(optionTexts(menu)).toEqual([
        '선택',
        '대시보드',
        '수거함',
        '조치 요청 관리',
        '전처리 결과 관리',
        '별도 데이터 관리',
        '회원 관리',
        '권한·메뉴 관리',
      ]);
      await user.selectOptions(menu, 'admin_results');
      expect(optionTexts(scope)).toEqual(['선택', '메뉴 접근', '조회', '파일 반영', '다운로드']);

      await user.selectOptions(grantee, 'admin');
      expect(optionTexts(target)).toEqual(['선택', '사용자']);
      await user.selectOptions(target, 'user');
      await waitFor(() => expect(optionTexts(menu)).toEqual(['선택', '대시보드', '수거함']));
      await user.selectOptions(menu, 'bins');
      expect(optionTexts(scope)).toEqual(['선택', '메뉴 접근', '조회', '등록']);
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('중간관리자는 위임받는 역할로 일반 관리자만 고를 수 있다', async () => {
    const { form } = await openForm(mockMidAdmin);
    expect(optionTexts(within(form).getByLabelText('위임받는 역할'))).toEqual(['선택', '일반 관리자']);
  });

  it(
    '시드에 있는 조합(일반 관리자→사용자·수거함·등록)은 "이미 같은 위임이 있습니다", 없는 조합은 201 뒤 목록에 나타난다',
    async () => {
      const { user, form, list } = await openForm(mockSuperAdmin);
      async function fill(grantee: string, target: string, menu: string, scope: string) {
        await user.selectOptions(within(form).getByLabelText('위임받는 역할'), grantee);
        await user.selectOptions(within(form).getByLabelText('대상 역할'), target);
        await waitFor(() =>
          expect(Array.from((within(form).getByLabelText('메뉴') as HTMLSelectElement).options).map((o) => o.value)).toContain(menu),
        );
        await user.selectOptions(within(form).getByLabelText('메뉴'), menu);
        await user.selectOptions(within(form).getByLabelText('범위'), scope);
        await user.click(within(form).getByRole('button', { name: '추가' }));
      }

      await fill('admin', 'user', 'bins', 'create');
      expect(await within(form).findByRole('alert')).toHaveTextContent('이미 같은 위임이 있습니다.');
      expect(permissionBodies('delegations:create')).toEqual([
        { grantee_role: 'admin', target_role: 'user', menu_key: 'bins', scope: 'create' },
      ]);

      await fill('mid_admin', 'admin', 'admin_members', 'delete');
      await waitFor(() => expect(screen.queryByRole('region', { name: '위임 추가' })).not.toBeInTheDocument());
      expect(await within(list).findByRole('status')).toHaveTextContent('위임을 추가했습니다.');
      await waitFor(() => expect(within(list).getByText('총 32건 중 1–20')).toBeInTheDocument());
      expect(mockPermissions.findDelegation('mid_admin', 'admin', 'admin_members', 'delete')?.is_active).toBe(true);

      await user.selectOptions(within(conditions()).getByLabelText('메뉴'), 'admin_members');
      await user.selectOptions(within(conditions()).getByLabelText('위임받는 역할'), 'mid_admin');
      await user.click(within(conditions()).getByRole('button', { name: '검색' }));
      await waitFor(() => expect(tableRows(list).map((row) => row[3])).toEqual(['메뉴 접근', '조회', '등록', '수정', '상태 변경', '삭제']));
      expect(tableRows(list)[5].slice(0, 6)).toEqual([
        '중간관리자',
        '일반 관리자',
        '회원 관리',
        '삭제',
        '유효',
        '목업 최고관리자(mock-superadmin)',
      ]);
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('필수 값을 고르지 않으면 요청 없이 입력란 오류, 서버 400 field 오류는 그 입력란에 보인다', async () => {
    const { user, form } = await openForm(mockMidAdmin);
    await user.click(within(form).getByRole('button', { name: '추가' }));
    const grantee = within(form).getByLabelText('위임받는 역할');
    expect(grantee).toHaveAttribute('aria-invalid', 'true');
    await settle();
    expect(permissionBodies('delegations:create')).toEqual([]);

    // 중간관리자 자기 위임 범위가 꺼진 조합은 서버가 403(범위 밖)이다.
    const own = mockPermissions.findDelegation('mid_admin', 'user', 'dashboard', 'read');
    if (!own) throw new Error('시드 위임이 없습니다');
    mockPermissions.setDelegationActive(own.id, false, null, '2026-12-04 10:00:00');
    const seeded = mockPermissions.findDelegation('admin', 'user', 'dashboard', 'read');
    expect(seeded).not.toBeNull();
    await user.selectOptions(grantee, 'admin');
    await user.selectOptions(within(form).getByLabelText('대상 역할'), 'user');
    await waitFor(() => expect(within(form).getByLabelText('메뉴')).toBeEnabled());
    await user.selectOptions(within(form).getByLabelText('메뉴'), 'dashboard');
    await user.selectOptions(within(form).getByLabelText('범위'), 'read');
    await user.click(within(form).getByRole('button', { name: '추가' }));
    expect(await within(form).findByRole('alert')).toHaveTextContent('권한이 없거나 위임 범위 밖입니다.');

    server.use(
      http.post(apiUrl(ADMIN_PERMISSION_PATHS.delegations), () =>
        HttpResponse.json(
          {
            code: 'INVALID_DELEGATION',
            message: '위임은 사용자가 아닌 역할에, 그 역할보다 낮은 역할을 대상으로만 줄 수 있습니다.',
            field: 'target_role',
          },
          { status: 400 },
        ),
      ),
    );
    await user.click(within(form).getByRole('button', { name: '추가' }));
    const target = within(form).getByLabelText('대상 역할');
    await waitFor(() => expect(target).toHaveAttribute('aria-invalid', 'true'));
    expect(fieldErrorOf(target)).toHaveTextContent('그 역할보다 낮은 역할을 대상으로만');
  });
});
