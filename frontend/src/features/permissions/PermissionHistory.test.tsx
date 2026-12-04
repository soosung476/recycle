import { waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_PERMISSION_PATHS } from '../../api/config';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { mockPermissions } from '../../mocks/permissionsData';
import { server } from '../../mocks/server';
import {
  LONG_TEST_TIMEOUT_MS,
  openPermissions,
  permissionBodies,
  region,
  relaxPermissionsAsyncTimeout,
  settle,
  tableRows,
  waitForListShown,
} from '../../test/permissions';
import { fieldErrorOf } from '../../test/renderApp';
import { historyRange, nextDay } from './historyRange';

relaxPermissionsAsyncTimeout();

function conditions(): HTMLElement {
  return region('권한 이력 조회 조건');
}

async function openHistory() {
  const app = await openPermissions(mockSuperAdmin, '?tab=history');
  const list = await waitForListShown('권한 이력 목록');
  return { ...app, list };
}

describe('기간 계산(AC-9)', () => {
  it('종료일을 포함하도록 다음 날 00:00:00을 보낸다(월말·연말·윤년)', () => {
    expect(nextDay('2026-12-04')).toBe('2026-12-05');
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nextDay('2028-02-28')).toBe('2028-02-29');
    expect(historyRange('2026-12-01', '2026-12-04')).toEqual({
      ok: true,
      changed_from: '2026-12-01 00:00:00',
      changed_to: '2026-12-05 00:00:00',
    });
    expect(historyRange('', '')).toEqual({ ok: true, changed_from: null, changed_to: null });
    expect(historyRange('2026-12-04', '2026-12-04')).toMatchObject({ ok: true });
    expect(historyRange('2026-12-05', '2026-12-04')).toMatchObject({ ok: false, errors: { changed_to: expect.any(String) } });
    expect(historyRange('2026-02-30', '')).toMatchObject({ ok: false, errors: { changed_from: expect.any(String) } });
  });
});

describe('권한 이력 검색(AC-9)', () => {
  it(
    '종류=메뉴 설정, 기간 2026-12-01~2026-12-04로 검색하면 kind·changed_from·changed_to(종료일 다음 날)가 실린다',
    async () => {
      const { user } = await openHistory();
      expect(permissionBodies('history')[0]).toEqual({
        role: null,
        menu_key: null,
        kind: null,
        changed_from: null,
        changed_to: null,
        page: 1,
        size: 20,
      });
      await user.selectOptions(within(conditions()).getByLabelText('종류'), 'menu');
      await user.type(within(conditions()).getByLabelText('시작일'), '2026-12-01');
      await user.type(within(conditions()).getByLabelText('종료일'), '2026-12-04');
      await user.click(within(conditions()).getByRole('button', { name: '검색' }));
      await waitFor(() =>
        expect(permissionBodies('history').at(-1)).toEqual({
          role: null,
          menu_key: null,
          kind: 'menu',
          changed_from: '2026-12-01 00:00:00',
          changed_to: '2026-12-05 00:00:00',
          page: 1,
          size: 20,
        }),
      );
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('메뉴 선택지를 불러오지 못하면 메뉴 조건 아래 안내가 보인다', async () => {
    server.use(
      http.get(apiUrl(ADMIN_PERMISSION_PATHS.role('admin')), () =>
        HttpResponse.json({ code: 'NOT_FOUND', message: '역할을 찾을 수 없습니다.' }, { status: 404 }),
      ),
    );
    await openHistory();
    const menuSelect = within(conditions()).getByLabelText('메뉴');
    await waitFor(() => expect(menuSelect).toHaveAccessibleDescription(/메뉴 선택지를 불러오지 못했습니다/));
  });

  it('시작일이 종료일보다 늦으면 요청 없이 입력란 오류다', async () => {
    const { user } = await openHistory();
    const calls = permissionBodies('history').length;
    await user.type(within(conditions()).getByLabelText('시작일'), '2026-12-05');
    await user.type(within(conditions()).getByLabelText('종료일'), '2026-12-04');
    await user.click(within(conditions()).getByRole('button', { name: '검색' }));
    const end = within(conditions()).getByLabelText('종료일');
    expect(end).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(end)).toHaveTextContent('종료일은 시작일과 같거나 늦어야 합니다.');
    await settle();
    expect(permissionBodies('history')).toHaveLength(calls);
  });

  it('서버 400 INVALID_DATETIME·INVALID_RANGE는 field 입력란에 보인다', async () => {
    server.use(
      http.post(apiUrl(ADMIN_PERMISSION_PATHS.historySearch), () =>
        HttpResponse.json(
          { code: 'INVALID_DATETIME', message: 'YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.', field: 'changed_from' },
          { status: 400 },
        ),
      ),
    );
    await openPermissions(mockSuperAdmin, '?tab=history');
    const start = within(conditions()).getByLabelText('시작일');
    await waitFor(() => expect(start).toHaveAttribute('aria-invalid', 'true'));
    expect(fieldErrorOf(start)).toHaveTextContent('YYYY-MM-DD HH:mm:ss 형식으로 입력하세요.');
    expect(region('권한 이력 목록')).toHaveTextContent('조회 조건을 확인해 주세요.');
  });

  it('메뉴 이름 변경·위임 생성·위임 무효·권한 회수 이력의 대상·결과·변경 내용·변경자 표시', async () => {
    mockPermissions.addHistory({
      kind: 'delegation',
      role: 'mid_admin',
      target_role: 'admin',
      menu_key: 'admin_members',
      scope: 'delete',
      granted: true,
      before: null,
      after: { is_active: true },
      actor_id: mockSuperAdmin.user.id,
      changed_at: '2026-12-01 10:00:00',
    });
    mockPermissions.addHistory({
      kind: 'delegation',
      role: 'mid_admin',
      target_role: 'admin',
      menu_key: 'admin_dashboard',
      scope: 'access',
      granted: false,
      before: { is_active: true },
      after: { is_active: false },
      actor_id: null,
      changed_at: '2026-12-02 10:00:00',
    });
    mockPermissions.addHistory({
      kind: 'menu',
      role: null,
      target_role: null,
      menu_key: 'admin_bins',
      scope: null,
      granted: null,
      before: { name: '수거함', sort_order: 2, is_active: true },
      after: { name: '수거함 목록', sort_order: 3, is_active: false },
      actor_id: mockSuperAdmin.user.id,
      changed_at: '2026-12-03 10:00:00',
    });
    mockPermissions.addHistory({
      kind: 'permission',
      role: 'user',
      target_role: null,
      menu_key: 'bins',
      scope: 'access',
      granted: true,
      before: { granted: false },
      after: { granted: true },
      actor_id: mockSuperAdmin.user.id,
      changed_at: '2026-12-03 11:00:00',
    });
    const { list } = await openHistory();
    expect(tableRows(list)).toEqual([
      ['2026-12-03 11:00:00', '권한', '사용자', '수거함', '메뉴 접근', '부여', '권한: 회수 → 부여', '목업 최고관리자(mock-superadmin)'],
      [
        '2026-12-03 10:00:00',
        '메뉴 설정',
        '-',
        '수거함',
        '-',
        '-',
        '이름: 수거함 → 수거함 목록, 순서: 2 → 3, 활성: 활성 → 비활성',
        '목업 최고관리자(mock-superadmin)',
      ],
      ['2026-12-02 10:00:00', '위임', '중간관리자 → 일반 관리자', '대시보드', '메뉴 접근', '무효', '유효 여부: 유효 → 무효', '시스템'],
      ['2026-12-01 10:00:00', '위임', '중간관리자 → 일반 관리자', '회원 관리', '삭제', '유효', '유효 여부: 유효(생성)', '목업 최고관리자(mock-superadmin)'],
    ]);
  });
});
