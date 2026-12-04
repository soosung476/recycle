import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockResultSets } from '../../mocks/dashboardData';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import { FIRST_LOAD_TIMEOUT_MS } from '../../test/dashboard';
import {
  card,
  cardEntries,
  dash,
  expectedRequestRow,
  expectedRequests,
  historyRows,
  lastListBody,
  LONG_TEST_TIMEOUT_MS,
  openRequestDetail,
  openRequestList,
  relaxRequestsAsyncTimeout,
  requestBodies,
  requestCalls,
  requestConditionsRegion,
  requestLink,
  requestListRegion,
  requestTableRows,
  SEED_DONE,
  SEED_RECEIVED,
  SEED_REVIEWING,
  waitForRequestDetail,
  waitForRequestListLoaded,
  waitForRequestListShown,
} from '../../test/requests';
import { renderApp, waitForPath, type RenderedApp } from '../../test/renderApp';

relaxRequestsAsyncTimeout();

const LEFT_SCROLL_Y = 360;
let scrollYDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  scrollYDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollY');
});

afterEach(() => {
  if (scrollYDescriptor) Object.defineProperty(window, 'scrollY', scrollYDescriptor);
});

function setScrollY(value: number) {
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => value });
}

/** 가장 최근에 반영한(업로드가 가장 늦은) 기간의 수거함 행 */
function latestRowOf(binId: string) {
  const set = [...mockResultSets].sort((a, b) => (a.uploaded_at < b.uploaded_at ? 1 : -1))[0];
  const row = set.latest.find((item) => item.bin_id === binId);
  if (!row) throw new Error(`행이 없습니다: ${binId}`);
  return row;
}

/** 새 탭으로 여는 클릭: 화면이 처리한 뒤 document에서 기본 동작만 막아 jsdom이 이동하지 않게 한다. */
function clickLeavingDefaultToBrowser(link: HTMLElement, init: MouseEventInit) {
  const stopNavigation = (event: Event) => event.preventDefault();
  document.addEventListener('click', stopNavigation);
  try {
    fireEvent.click(link, init);
  } finally {
    document.removeEventListener('click', stopNavigation);
  }
}

/** 요청을 12건으로 늘린다(B001~B008 접수, 행 수 10이면 2쪽) */
function addRequests() {
  for (let index = 1; index <= 8; index += 1) {
    mockDb.createInspectionRequest('mock-user-0002', `B00${index}`, `요청 ${index}`);
  }
}

async function goToPage2(user: RenderedApp['user']) {
  await user.selectOptions(within(requestListRegion()).getByLabelText('한 페이지 행 수'), '10');
  await waitFor(() => expect(lastListBody()).toMatchObject({ page: 1, size: 10 }));
  await waitForRequestListLoaded();
  await waitFor(() => expect(requestTableRows()).toHaveLength(10));
  await user.click(within(requestListRegion()).getByRole('button', { name: '다음' }));
  await waitFor(() => expect(lastListBody()).toMatchObject({ page: 2, size: 10 }));
  await waitForRequestListLoaded();
  await waitFor(() => expect(requestTableRows()).toHaveLength(2));
}

describe('조치 요청 상세(AC-3)', () => {
  it('목록 행의 수거함 링크로 상세를 열면 요청 정보·수거함 기준 정보·최근 측정 상태·처리 이력(오래된 순)이 보인다', async () => {
    const { user, router } = await openRequestList(mockSuperAdmin);
    const link = requestLink(SEED_REVIEWING);
    expect(link).toHaveAttribute('href', `/admin/requests/${SEED_REVIEWING}`);
    await user.click(link);
    await waitForPath(router, `/admin/requests/${SEED_REVIEWING}`);
    await waitForRequestDetail();

    await waitFor(() =>
      expect(cardEntries('요청 정보')).toEqual([
        ['수거함', '금촌2동 행정복지센터 실습 2호 (B002)'],
        ['구역(요청 당시)', '금촌2동 행정복지센터'],
        ['요청자', '목업 다른 사용자 (mock-other01)'],
        ['요청 사유', '수거함 투입구가 막혀 있습니다.'],
        ['요청 시각', '2026-11-30 10:15:00'],
        ['상태', '검토 중'],
        ['처리 결과', dash],
        ['처리 사유', dash],
        ['처리자', '목업 일반 관리자 (mock-admin01)'],
        ['처리 시각', '2026-11-30 13:00:00'],
      ]),
    );
    expect(within(card('요청 정보')).getByText('검토 중')).toHaveClass('request-status--reviewing');
    expect(cardEntries('수거함 기준 정보')).toEqual([
      ['수거함', '금촌2동 행정복지센터 실습 2호 (B002)'],
      ['구역', '금촌2동 행정복지센터'],
      ['유형', '종이팩'],
      ['경보 기준', '80.0%'],
    ]);
    const row = latestRowOf('B002');
    const latest = cardEntries('최근 측정 상태');
    expect(latest[0]).toEqual(['기간', `${row.period_start} ~ ${row.period_end}`]);
    expect(latest.find(([term]) => term === '적재율')?.[1]).toBe(`${row.fill_pct?.toFixed(1)}%`);
    expect(latest.find(([term]) => term === '측정 시각')?.[1]).toBe(row.measured_at);
    expect(historyRows()).toEqual([
      ['2026-11-30 10:15:00', '등록', dash, '접수', dash, '수거함 투입구가 막혀 있습니다.', '목업 다른 사용자 (mock-other01)'],
      ['2026-11-30 13:00:00', '상태 변경', '접수', '검토 중', dash, dash, '목업 일반 관리자 (mock-admin01)'],
    ]);
    expect(screen.getByRole('link', { name: '목록으로' })).toHaveAttribute('href', '/admin/requests');
  });

  it('미확인 수거함의 최근 상태는 0이 아니라 "미확인"이고, latest가 null이면 안내 문구가 보인다', async () => {
    await openRequestDetail(mockSuperAdmin, SEED_RECEIVED);
    const row = latestRowOf('B090');
    expect(row.fill_pct).toBeNull();
    await waitFor(() =>
      expect(cardEntries('최근 측정 상태')).toEqual([
        ['기간', `${row.period_start} ~ ${row.period_end}`],
        ['초과 여부', '미확인'],
        ['적재율', '미확인'],
        ['초과량', '미확인'],
        ['측정 시각', '미확인'],
        ['마지막 수거 시각', row.last_collected_at ?? dash],
      ]),
    );
    expect(within(card('최근 측정 상태')).queryByText(/^0/)).not.toBeInTheDocument();
  });

  it('latest가 null이면 "반영된 결과에 이 수거함 행이 없습니다"가 보인다', async () => {
    server.use(
      http.get(apiUrl('/api/v1/admin/requests/:requestId'), () =>
        HttpResponse.json({
          request_id: SEED_REVIEWING,
          bin_id: 'B002',
          bin_name: '금촌2동 행정복지센터 실습 2호',
          zone_id: 'PZ001',
          zone_name: '금촌2동 행정복지센터',
          reason: '사유',
          status: 'reviewing',
          result: null,
          result_reason: null,
          requester: { member_id: 'm1', login_id: 'mock-other01', display_name: '목업 다른 사용자' },
          created_at: '2026-11-30 10:15:00',
          updated_at: '2026-11-30 13:00:00',
          processed_by: null,
          processed_at: null,
          version: 2,
          bin: {
            bin_id: 'B002',
            bin_name: '금촌2동 행정복지센터 실습 2호',
            zone_id: 'PZ001',
            zone_name: '금촌2동 행정복지센터',
            bin_type: '종이팩',
            threshold_pct: 80,
          },
          latest: null,
          history: [],
        }),
      ),
    );
    await openRequestDetail(mockSuperAdmin, SEED_REVIEWING);
    expect(within(card('최근 측정 상태')).getByText('반영된 결과에 이 수거함 행이 없습니다.')).toBeInTheDocument();
    expect(within(card('최근 측정 상태')).queryByRole('definition')).not.toBeInTheDocument();
  });

  it('없는 요청(404)은 "요청을 찾을 수 없습니다"와 목록 링크가 보인다', async () => {
    mockDb.signIn(mockSuperAdmin);
    const { user, router } = renderApp('/admin/requests/mock-ir-9999');
    expect(await screen.findByText('요청을 찾을 수 없습니다.', {}, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '요청 정보' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: '조치 요청 목록 보기' }));
    await waitForPath(router, '/admin/requests');
    await waitForRequestListShown();
  });

  it('400 field request_id도 같은 안내다', async () => {
    server.use(
      http.get(apiUrl('/api/v1/admin/requests/:requestId'), () =>
        HttpResponse.json(
          { code: 'VALIDATION_ERROR', message: '입력값이 올바르지 않습니다.', field: 'request_id' },
          { status: 400 },
        ),
      ),
    );
    mockDb.signIn(mockSuperAdmin);
    renderApp('/admin/requests/not-a-uuid');
    expect(await screen.findByText('요청을 찾을 수 없습니다.', {}, { timeout: FIRST_LOAD_TIMEOUT_MS })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '조치 요청 목록 보기' })).toHaveAttribute('href', '/admin/requests');
  });
});

describe('목록 조건·쪽 복원(AC-3)', () => {
  it.each([
    ['"목록으로" 링크', 'link'],
    ['브라우저 뒤로 가기', 'back'],
  ] as const)(
    '행 수 10·2쪽에서 상세로 갔다가 %s로 돌아오면 같은 본문으로 다시 조회하고 초점·스크롤을 되돌린다',
    async (_label, way) => {
      addRequests();
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      const { user, router, store } = await openRequestList(mockSuperAdmin);
      await goToPage2(user);
      const page2Body = { status: null, keyword: null, page: 2, size: 10 };
      expect(lastListBody()).toEqual(page2Body);
      // 2쪽은 가장 오래된 두 요청(보류·완료)이다.
      const target = SEED_DONE;
      expect(requestTableRows().map((row) => row[0])).toEqual(['2026-11-29 14:05:00', '2026-11-28 15:20:00']);

      setScrollY(LEFT_SCROLL_Y);
      await user.click(requestLink(target));
      await waitForPath(router, `/admin/requests/${target}`);
      await waitForRequestDetail();
      expect(store.getState().requests.restore).toEqual({ requestId: target, scrollY: LEFT_SCROLL_Y });
      setScrollY(0);
      const callsBefore = requestCalls('list');

      if (way === 'link') {
        await user.click(screen.getByRole('link', { name: '목록으로' }));
      } else {
        await act(async () => {
          await router.navigate(-1);
        });
      }
      await waitForPath(router, '/admin/requests');
      await waitFor(() => expect(requestCalls('list')).toBeGreaterThan(callsBefore));
      expect(requestBodies('list').slice(callsBefore)).toEqual([page2Body]);
      await waitForRequestListShown();
      expect(within(requestListRegion()).getByText('총 12건 중 11–12')).toBeInTheDocument();
      expect(within(requestListRegion()).getByLabelText('한 페이지 행 수')).toHaveValue('10');
      expect(within(requestConditionsRegion()).getByLabelText('상태')).toHaveValue('');
      await waitFor(() => expect(requestLink(target)).toHaveFocus());
      expect(scrollTo).toHaveBeenCalledWith(0, LEFT_SCROLL_Y);
      expect(store.getState().requests.restore).toBeNull();
    },
    LONG_TEST_TIMEOUT_MS,
  );

  it('검색 조건(상태·검색어)도 상세에서 돌아오면 그대로다', async () => {
    const { user, router } = await openRequestList(mockSuperAdmin);
    await user.selectOptions(within(requestConditionsRegion()).getByLabelText('상태'), 'reviewing');
    await user.type(within(requestConditionsRegion()).getByLabelText('검색어'), 'b00');
    await user.click(within(requestConditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastListBody()).toEqual({ status: 'reviewing', keyword: 'b00', page: 1, size: 20 }));
    await waitForRequestListLoaded();
    await waitFor(() => expect(requestTableRows()).toHaveLength(1));
    await user.click(requestLink(SEED_REVIEWING));
    await waitForRequestDetail();
    await act(async () => {
      await router.navigate(-1);
    });
    await waitForPath(router, '/admin/requests');
    await waitForRequestListShown();
    expect(lastListBody()).toEqual({ status: 'reviewing', keyword: 'b00', page: 1, size: 20 });
    expect(within(requestConditionsRegion()).getByLabelText('상태')).toHaveValue('reviewing');
    expect(within(requestConditionsRegion()).getByLabelText('검색어')).toHaveValue('b00');
    expect(requestTableRows()).toEqual(expectedRequests({ status: 'reviewing', keyword: 'b00' }).map(expectedRequestRow));
  });

  it('Ctrl·Meta·Shift·가운데 버튼 클릭은 복원 정보를 남기지 않는다', async () => {
    const { router, store } = await openRequestList(mockSuperAdmin);
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
      clickLeavingDefaultToBrowser(requestLink(SEED_REVIEWING), init);
      expect(store.getState().requests.restore).toBeNull();
    }
    expect(router.state.location.pathname).toBe('/admin/requests');
  });
});
