import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import {
  binsCalls,
  binTableIds,
  detailBodies,
  expectedAllTab,
  expectedConditionRows,
  expectedSorted,
  listBodies,
  overridePermissions,
  relaxBinsAsyncTimeout,
  tab,
  withoutMenuPath,
} from '../../test/bins';
import {
  DEFAULT_PERIOD,
  FIRST_LOAD_TIMEOUT_MS,
  metaValue,
  openDashboard,
  OTHER_PERIOD,
  sectionByTitle,
} from '../../test/dashboard';
import { waitForPath, type RenderedApp } from '../../test/renderApp';

relaxBinsAsyncTimeout();

const ZONE_TABLE = '구역·기간 상세';
const HOURLY_CARD = '선택 수거함의 시간대별 평균 적재율';

/** 대시보드 조회 조건에서 2026-11-28 기간을 적용한다. */
async function applyOtherPeriod(user: RenderedApp['user']) {
  const conditions = screen.getByRole('region', { name: '조회 조건' });
  await user.click(within(conditions).getByRole('button', { name: '2026-11-28 00:00 ~ 2026-11-28 12:00' }));
  await user.click(within(conditions).getByRole('button', { name: '조회' }));
  await waitFor(() => expect(metaValue('기준 기간')).toContain('2026-11-28 00:00:00 ~ 2026-11-28 12:00:00'));
}

describe('대시보드 → 수거함 연결(AC-9)', () => {
  it('(①) mock-superadmin 대시보드에서 PZ005 행의 "수거함 목록 보기"를 누르면 /admin/bins로 가고 대시보드 기간·PZ005·전체 탭·1쪽으로 조회한다', async () => {
    const { user, router } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await applyOtherPeriod(user);
    expect(binsCalls('admin').list).toBe(0);

    const table = within(sectionByTitle(ZONE_TABLE)).getByRole('table');
    expect(within(table).getByRole('columnheader', { name: '수거함' })).toBeInTheDocument();
    await user.click(within(table).getByRole('button', { name: /^수거함 목록 보기 \(.*PZ005\)$/ }));

    await waitForPath(router, '/admin/bins');
    await waitFor(() => expect(listBodies('admin').length).toBeGreaterThanOrEqual(1));
    expect(listBodies('admin')[0]).toEqual({
      period_start: OTHER_PERIOD,
      zone_id: 'PZ005',
      bin_type: null,
      tab: 'all',
      status: null,
      keyword: '',
      sort: null,
      page: 1,
      page_size: 20,
    });
    expect(router.state.location.search).toBe('');
    expect(await screen.findByRole('tab', { name: /^전체/ }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    const conditions = screen.getByRole('region', { name: '조회 조건' });
    expect(within(conditions).getByLabelText('시작 날짜')).toHaveValue('2026-11-28');
    expect(within(conditions).getByLabelText('구역')).toHaveValue('PZ005');
    const expected = expectedSorted(
      expectedAllTab(expectedConditionRows(OTHER_PERIOD, { zoneIds: ['PZ005'] })),
      null,
    );
    await waitFor(() => expect(binTableIds()).toEqual(expected.map((row) => row.bin_id)));
  });

  it('(①) 목록에서 다른 탭·행 수를 쓰던 중이어도 대시보드 연결은 전체 탭·1쪽으로 바꾼다(행 수는 유지)', async () => {
    const { user, router } = await openDashboard('/dashboard', mockUser);
    await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '수거함' }));
    await waitForPath(router, '/bins');
    await screen.findByRole('tab', { name: /^미확인/ }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    await user.click(tab('미확인'));
    await user.selectOptions(await screen.findByLabelText('한 페이지 행 수'), '50');
    await waitFor(() => expect(listBodies('user').at(-1)).toMatchObject({ tab: 'unknown', page_size: 50 }));

    await user.click(within(screen.getByRole('navigation', { name: '주 메뉴' })).getByRole('link', { name: '대시보드' }));
    await waitForPath(router, '/dashboard');
    const table = within(
      await screen.findByRole('region', { name: ZONE_TABLE }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).getByRole('table');
    const before = listBodies('user').length;
    await user.click(within(table).getByRole('button', { name: /^수거함 목록 보기 \(.*PZ005\)$/ }));

    await waitForPath(router, '/bins');
    await waitFor(() => expect(listBodies('user').length).toBeGreaterThan(before));
    expect(listBodies('user')[before]).toEqual({
      period_start: DEFAULT_PERIOD,
      zone_id: 'PZ005',
      bin_type: null,
      tab: 'all',
      status: null,
      keyword: '',
      sort: null,
      page: 1,
      page_size: 50,
    });
  });

  it('(②) 차트 2의 "이 수거함 상세 보기"는 /admin/bins/{선택 bin_id}로 가고 detail 기간이 대시보드 기간이다', async () => {
    const { user, router } = await openDashboard('/admin/dashboard', mockSuperAdmin);
    await applyOtherPeriod(user);
    const card = sectionByTitle(HOURLY_CARD);
    await user.selectOptions(within(card).getByLabelText('수거함'), 'B017');

    const link = within(card).getByRole('link', { name: '이 수거함 상세 보기' });
    expect(link).toHaveAttribute('href', '/admin/bins/B017');
    await user.click(link);

    await waitForPath(router, '/admin/bins/B017');
    await waitFor(() => expect(detailBodies('admin')).toEqual([{ period_start: OTHER_PERIOD, bin_id: 'B017' }]));
    expect(await screen.findByRole('region', { name: '센서 최신 상태' }, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(binsCalls('user').detail).toBe(0);

    // 상세에서 목록으로 가면 대시보드 기간과 그 수거함의 구역으로 조회한다.
    await user.click(screen.getByRole('link', { name: '목록으로' }));
    await waitForPath(router, '/admin/bins');
    await waitFor(() => expect(listBodies('admin').length).toBeGreaterThanOrEqual(1));
    expect(listBodies('admin')[0]).toMatchObject({ period_start: OTHER_PERIOD, zone_id: 'PZ003', tab: 'all', page: 1 });
  });

  it('(③) 권한 응답에서 수거함 메뉴를 빼면 두 연결이 보이지 않는다', async () => {
    overridePermissions((menus) => withoutMenuPath(menus, '/admin/bins'));
    await openDashboard('/admin/dashboard', mockSuperAdmin);

    const table = within(sectionByTitle(ZONE_TABLE)).getByRole('table');
    expect(within(table).queryByRole('button', { name: /수거함 목록 보기/ })).not.toBeInTheDocument();
    expect(within(table).queryByRole('columnheader', { name: '수거함' })).not.toBeInTheDocument();
    expect(screen.queryByText('막대를 누르면 그 구역의 수거함 목록으로 이동합니다.')).not.toBeInTheDocument();
    const card = sectionByTitle(HOURLY_CARD);
    await within(card).findByLabelText('수거함');
    expect(within(card).queryByRole('link', { name: '이 수거함 상세 보기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /상세 보기/ })).not.toBeInTheDocument();
  });

  it('(③) 수거함 메뉴가 있으면 두 연결과 막대 안내가 보인다(대조)', async () => {
    await openDashboard('/admin/dashboard', mockSuperAdmin);

    const table = within(sectionByTitle(ZONE_TABLE)).getByRole('table');
    expect(within(table).getAllByRole('button', { name: /^수거함 목록 보기/ })).toHaveLength(15);
    expect(screen.getByText('막대를 누르면 그 구역의 수거함 목록으로 이동합니다.')).toBeInTheDocument();
    const card = sectionByTitle(HOURLY_CARD);
    expect(await within(card).findByRole('link', { name: '이 수거함 상세 보기' })).toHaveAttribute(
      'href',
      '/admin/bins/B001',
    );
  });
});
