import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { ADMIN_MEMBER_PATHS } from '../../api/config';
import { mockZones } from '../../mocks/dashboardData';
import { mockDb } from '../../mocks/db';
import { mockMidAdmin, mockSuperAdmin, mockUser, mockUserWithoutZones } from '../../mocks/fixtures';
import { apiUrl, membersCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { overridePermissions } from '../../test/bins';
import { FIRST_LOAD_TIMEOUT_MS, sectionByTitle } from '../../test/dashboard';
import {
  card,
  historyRows,
  LONG_TEST_TIMEOUT_MS,
  memberBodies,
  openMemberDetail,
  relaxMembersAsyncTimeout,
  settle,
  waitForHistoryLoaded,
  withMemberActions,
  zoneDisplayName,
} from '../../test/members';
import { submitLogin, waitForPath } from '../../test/renderApp';

relaxMembersAsyncTimeout();

const ALL_ZONE_IDS = mockZones.map((zone) => zone.zone_id).sort();

function zonesCard(): HTMLElement {
  return card('담당 구역');
}

function zoneBox(zoneId: string): HTMLInputElement {
  return within(zonesCard()).getByRole('checkbox', { name: zoneDisplayName(zoneId) });
}

function checkedZoneIds(): string[] {
  return within(zonesCard())
    .getAllByRole('checkbox')
    .filter((box) => (box as HTMLInputElement).checked)
    .map((box) => (box as HTMLInputElement).value);
}

async function openZones(target = mockUser) {
  const app = await openMemberDetail(mockSuperAdmin, target);
  await within(zonesCard()).findAllByRole('checkbox');
  return app;
}

describe('담당 구역(AC-10)', () => {
  it('(①) 구역 15개 체크박스(fieldset·legend)와 S4 표시명이 보이고 PZ001·PZ002·PZ005가 체크되어 있다', async () => {
    await openZones();
    const group = within(zonesCard()).getByRole('group', { name: '담당 구역 선택' });
    expect(group.tagName).toBe('FIELDSET');
    const boxes = within(group).getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((box) => box.value)).toEqual(ALL_ZONE_IDS);
    expect(boxes.map((box) => box.labels?.[0]?.textContent)).toEqual(ALL_ZONE_IDS.map(zoneDisplayName));
    // 이름이 겹치는 구역은 '이름 · ID'
    expect(zoneDisplayName('PZ002')).toBe('운정1동 행정복지센터 · PZ002');
    expect(zoneBox('PZ002')).toBeInTheDocument();
    expect(zoneDisplayName('PZ001')).toBe('금촌2동 행정복지센터');
    expect(checkedZoneIds()).toEqual(['PZ001', 'PZ002', 'PZ005']);
  });

  it('(②) PZ002를 해제하고 PZ003을 체크해 저장하면 zone_id 순 본문을 보내고 저장 안내·이력(추가·해제 표시명)이 보인다', async () => {
    const { user } = await openZones();
    await user.click(zoneBox('PZ002'));
    await user.click(zoneBox('PZ003'));
    await user.click(within(zonesCard()).getByRole('button', { name: '담당 구역 저장' }));

    expect(await within(zonesCard()).findByText('담당 구역을 저장했습니다.')).toHaveAttribute('role', 'status');
    expect(memberBodies('zones:update')).toEqual([{ zone_ids: ['PZ001', 'PZ003', 'PZ005'] }]);
    expect(checkedZoneIds()).toEqual(['PZ001', 'PZ003', 'PZ005']);
    expect(mockDb.zoneIdsOf(mockUser.user.id)).toEqual(['PZ001', 'PZ003', 'PZ005']);
    await waitForHistoryLoaded();
    await waitFor(() =>
      expect(historyRows()[0]?.slice(1)).toEqual([
        '담당 구역 배정',
        `추가: ${zoneDisplayName('PZ003')} / 해제: ${zoneDisplayName('PZ002')}`,
        '목업 최고관리자(mock-superadmin)',
      ]),
    );
  });

  it('(③) 모두 해제해 저장하면 빈 배열을 보낸다', async () => {
    const { user } = await openZones();
    for (const zoneId of ['PZ001', 'PZ002', 'PZ005']) await user.click(zoneBox(zoneId));
    expect(checkedZoneIds()).toEqual([]);
    await user.click(within(zonesCard()).getByRole('button', { name: '담당 구역 저장' }));
    await within(zonesCard()).findByText('담당 구역을 저장했습니다.');
    expect(memberBodies('zones:update')).toEqual([{ zone_ids: [] }]);
    expect(mockDb.zoneIdsOf(mockUser.user.id)).toEqual([]);
  });

  it(
    '(④) mock-user02에게 PZ007을 배정하면 그 사용자의 대시보드 구역이 PZ007 하나이고 담당 구역 없음 안내가 사라진다',
    async () => {
      const { user, router } = await openZones(mockUserWithoutZones);
      expect(checkedZoneIds()).toEqual([]);
      await user.click(zoneBox('PZ007'));
      await user.click(within(zonesCard()).getByRole('button', { name: '담당 구역 저장' }));
      await within(zonesCard()).findByText('담당 구역을 저장했습니다.');
      expect(memberBodies('zones:update')).toEqual([{ zone_ids: ['PZ007'] }]);

      await user.click(screen.getByRole('button', { name: '로그아웃' }));
      await waitForPath(router, '/admin/login');
      await act(async () => {
        await router.navigate('/login');
      });
      await waitForPath(router, '/login');
      await submitLogin(user, mockUserWithoutZones.user.login_id, mockUserWithoutZones.password);
      await waitForPath(router, '/');
      await user.click(within(await screen.findByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '대시보드' }));
      await waitForPath(router, '/dashboard');

      await screen.findByRole('region', { name: '현재 기준 초과 수거함' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
      const zoneSelect = within(sectionByTitle('조회 조건')).getByLabelText('구역') as HTMLSelectElement;
      expect(Array.from(zoneSelect.options, (option) => [option.value, option.textContent])).toEqual([
        ['', '전체 구역'],
        ['PZ007', mockZones.find((zone) => zone.zone_id === 'PZ007')?.zone_name],
      ]);
      expect(screen.queryByText('담당 구역이 없습니다')).not.toBeInTheDocument();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('(⑤) 400 field: zone_ids는 서버 문구를 카드 안에 보이고 고른 값을 유지한다', async () => {
    server.use(
      http.put(apiUrl(ADMIN_MEMBER_PATHS.zones(mockUser.user.id)), async ({ request }) => {
        mockDb.recordCall(membersCallKey('zones:update'), await request.clone().json());
        return HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '구역 목록에 없는 zone_id가 있습니다.', field: 'zone_ids' },
          { status: 400 },
        );
      }),
    );
    const { user } = await openZones();
    await user.click(zoneBox('PZ010'));
    await user.click(within(zonesCard()).getByRole('button', { name: '담당 구역 저장' }));
    const alert = await within(zonesCard()).findByRole('alert');
    expect(alert).toHaveTextContent('구역 목록에 없는 zone_id가 있습니다.');
    expect(checkedZoneIds()).toEqual(['PZ001', 'PZ002', 'PZ005', 'PZ010']);
    expect(within(zonesCard()).queryByText('담당 구역을 저장했습니다.')).not.toBeInTheDocument();
  });

  it('(⑥) 관리자 역할 회원 상세에는 체크박스가 없고 안내가 보인다', async () => {
    await openMemberDetail(mockSuperAdmin, mockMidAdmin);
    await within(card('변경 이력')).findByRole('table');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '담당 구역' })).not.toBeInTheDocument();
    expect(screen.getByText('관리자 역할은 모든 구역을 조회합니다.')).toBeInTheDocument();
  });

  it('(⑥) update가 없는 권한이면 배정된 구역이 읽기 전용 목록이고, 없으면 배정된 구역이 없다는 안내다', async () => {
    overridePermissions((menus) => withMemberActions(menus, ['read', 'create', 'delete', 'status']));
    await openMemberDetail(mockSuperAdmin, mockUser);
    await waitFor(() =>
      expect(within(zonesCard()).getAllByRole('listitem').map((item) => item.textContent)).toEqual(
        ['PZ001', 'PZ002', 'PZ005'].map(zoneDisplayName),
      ),
    );
    expect(within(zonesCard()).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(zonesCard()).queryByRole('button', { name: '담당 구역 저장' })).not.toBeInTheDocument();
  });

  it('(⑥) 담당 구역이 없는 사용자를 읽기 전용으로 보면 배정된 구역이 없다고 안내한다', async () => {
    overridePermissions((menus) => withMemberActions(menus, ['read']));
    await openMemberDetail(mockSuperAdmin, mockUserWithoutZones);
    expect(await within(zonesCard()).findByText('배정된 구역이 없습니다.')).toBeInTheDocument();
    await settle();
    expect(within(zonesCard()).queryByRole('checkbox')).not.toBeInTheDocument();
  });
});
