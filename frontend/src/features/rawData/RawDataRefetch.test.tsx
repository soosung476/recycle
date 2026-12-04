/**
 * 별도 데이터 관리 재조회 실패·조회 중 권한 회수(C2 R-3·R-4): 같은 조건 재조회·탭 복귀 재조회가 실패하면 캐시에 남은
 * 이전 행 대신 오류 안내를 보이고, 화면을 연 뒤 권한이 회수되어 403이면 권한·메뉴를 다시 받는다(G7).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN_RAW_DATA_PATHS } from '../../api/config';
import type { MenuNode } from '../../api/types';
import { mockDb } from '../../mocks/db';
import { adminMenusFor, mockAdmin, mockSuperAdmin } from '../../mocks/fixtures';
import { apiUrl } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  bodyRows,
  conditionsRegion,
  lastRawBody,
  openRawData,
  relaxRawDataAsyncTimeout,
  resultsRegion,
  resultsTable,
  waitForResults,
} from '../../test/rawData';

beforeAll(() => {
  relaxRawDataAsyncTimeout();
});

const failing = { bins: false, failures: 0 };

afterEach(() => {
  failing.bins = false;
  failing.failures = 0;
});

/** failing.bins가 참이면 master 검색을 500으로 답하고(횟수를 센다), 아니면 기본 목 핸들러로 넘긴다. */
function failBinsWhenFlagged() {
  server.use(
    http.post(apiUrl(ADMIN_RAW_DATA_PATHS.binsSearch), () => {
      if (!failing.bins) return undefined;
      failing.failures += 1;
      return HttpResponse.json({ code: 'INTERNAL_ERROR', message: '서버 오류', trace_id: 't-2' }, { status: 500 });
    }),
  );
}

function resultsTableShown(): boolean {
  return within(resultsRegion()).queryByRole('table') !== null;
}

describe('재조회 실패(R-3)', () => {
  it('첫 조회 성공 뒤 같은 조건으로 다시 조회해 500이면 이전 행 대신 ErrorNotice, 다시 시도 중 비활성, 성공하면 행이 보인다', async () => {
    failBinsWhenFlagged();
    const { user } = await openRawData(mockSuperAdmin);
    await waitForResults();
    expect(bodyRows(resultsTable())[0][0]).toBe('B001');

    failing.bins = true;
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    const alert = await within(resultsRegion()).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    // 같은 조건으로 한 번 다시 요청했고 그 요청이 실패했다.
    expect(failing.failures).toBe(1);
    expect(lastRawBody('bins')).toEqual({ page: 1, size: 20 });
    await waitForResults();
    expect(resultsTableShown()).toBe(false);

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(apiUrl(ADMIN_RAW_DATA_PATHS.binsSearch), async () => {
        await gate;
        return undefined;
      }),
    );
    failing.bins = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(resultsRegion()).getByRole('button', { name: '다시 시도' })).toBeDisabled());
    // 다시 받는 동안에도 이전 행을 다시 꺼내 보이지 않는다.
    expect(resultsTableShown()).toBe(false);
    release();
    await waitFor(() => expect(within(resultsRegion()).queryByRole('alert')).not.toBeInTheDocument());
    await waitForResults();
    expect(bodyRows(resultsTable())[0][0]).toBe('B001');
  });

  it('다른 탭에 갔다가 돌아올 때 재조회가 500이면 이전 행 대신 ErrorNotice, 다시 시도에 성공하면 행이 보인다', async () => {
    failBinsWhenFlagged();
    const { user } = await openRawData(mockSuperAdmin);
    await waitForResults();
    expect(bodyRows(resultsTable())[0][0]).toBe('B001');

    await user.click(screen.getByRole('tab', { name: 'collections.csv(수거)' }));
    await waitFor(() => expect(lastRawBody('collections')).toEqual({ page: 1, size: 20 }));
    await waitForResults();

    failing.bins = true;
    await user.click(screen.getByRole('tab', { name: 'master.csv(수거함 기준)' }));
    const alert = await within(resultsRegion()).findByRole('alert');
    expect(alert).toHaveTextContent('데이터를 불러오지 못했습니다');
    expect(failing.failures).toBe(1);
    await waitForResults();
    expect(resultsTableShown()).toBe(false);

    failing.bins = false;
    await user.click(within(alert).getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(within(resultsRegion()).queryByRole('alert')).not.toBeInTheDocument());
    await waitForResults();
    expect(bodyRows(resultsTable())[0][0]).toBe('B001');
  });
});

/** 일반 관리자 메뉴 트리에서 별도 데이터 관리 메뉴의 actions를 바꾼다(null이면 메뉴를 뺀다). */
function withRawDataMenu(actions: MenuNode['actions'] | null): MenuNode[] {
  return adminMenusFor('admin').map((menu) => ({
    ...menu,
    children: menu.children.flatMap((child) => {
      if (child.key !== 'admin_raw_data') return [child];
      return actions === null ? [] : [{ ...child, actions }];
    }),
  }));
}

describe('조회 중 권한 회수(R-4, G7)', () => {
  /** 화면을 연 뒤 목의 메뉴를 바꾸고 새 조건으로 조회한다. 조회 직전의 권한 조회 횟수를 돌려준다. */
  async function revokeAndSearch(actions: MenuNode['actions'] | null): Promise<number> {
    const { user } = await openRawData(mockAdmin);
    await waitForResults();
    const permissionCalls = mockDb.callCount('permissions');
    mockDb.setMenus('admin', withRawDataMenu(actions));
    await user.type(within(conditionsRegion()).getByLabelText('수거함 ID'), 'B002');
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastRawBody('bins')).toEqual({ bin_id: 'B002', page: 1, size: 20 }));
    return permissionCalls;
  }

  it('read 실행권이 회수되면 검색 403 뒤 권한·메뉴를 다시 받고, 메뉴는 남아 있으므로 결과 영역에 권한 안내를 보인다', async () => {
    const permissionCalls = await revokeAndSearch([]);
    const alert = await within(resultsRegion()).findByRole('alert');
    expect(alert).toHaveTextContent('이 원본을 조회할 권한이 없습니다.');
    await waitFor(() => expect(mockDb.callCount('permissions')).toBeGreaterThan(permissionCalls));
    expect(resultsTableShown()).toBe(false);
    expect(screen.getByRole('tablist', { name: '원본 파일' })).toBeInTheDocument();
  });

  it('메뉴가 회수되면 검색 403 뒤 권한·메뉴를 다시 받아 403 화면으로 바뀐다', async () => {
    const permissionCalls = await revokeAndSearch(null);
    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
    expect(mockDb.callCount('permissions')).toBeGreaterThan(permissionCalls);
    expect(screen.queryByRole('tablist', { name: '원본 파일' })).not.toBeInTheDocument();
  });
});
