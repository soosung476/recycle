import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { BIN_PATHS } from '../../api/config';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import { apiUrl, binsCallKey, dashboardCallKey } from '../../mocks/handlers';
import { server } from '../../mocks/server';
import {
  ALL_ZONES,
  binMetaValue,
  binsCalls,
  binTableIds,
  binTableRows,
  conditionsRegion,
  expectedAllTab,
  expectedConditionRows,
  expectedCounts,
  expectedRecommended,
  expectedRowText,
  expectedSorted,
  lastListBody,
  listBodies,
  listRegion,
  openBinList,
  relaxBinsAsyncTimeout,
  SEED_OPEN_BIN,
  settle,
  tab,
  USER01_ZONES,
  waitForListLoaded,
} from '../../test/bins';
import { DEFAULT_PERIOD } from '../../test/dashboard';
import { fieldErrorOf, renderApp } from '../../test/renderApp';

relaxBinsAsyncTimeout();

const KST_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function columnHeader(name: RegExp) {
  return within(listRegion()).getByRole('columnheader', { name });
}

describe('사용자 수거함 목록 기본(AC-3)', () => {
  it('(①②③) mock-user01: 사용자 filters·list만 부르고, 수거 권장 탭은 담당 구역 초과 수거함을 R1 순서로 보인다', async () => {
    const { router } = await openBinList('/bins', mockUser);

    // ① 첫 list 본문(POST, URL 쿼리 없음)
    expect(listBodies('user')[0]).toEqual({
      period_start: '2026-11-29 00:00:00',
      zone_id: null,
      bin_type: null,
      tab: 'recommended',
      status: null,
      keyword: '',
      sort: null,
      page: 1,
      page_size: 20,
    });
    expect(binsCalls('user').filters).toBeGreaterThanOrEqual(1);
    expect(binsCalls('admin')).toEqual({ filters: 0, list: 0, detail: 0, inspection: 0 });
    expect(binsCalls('user').detail).toBe(0);
    expect(mockDb.callCount(dashboardCallKey('user', 'summary'))).toBe(0);
    expect(mockDb.callCount(dashboardCallKey('user', 'filters'))).toBe(0);
    expect(router.state.location.search).toBe('');

    // ② 탭 건수와 행: 원본 행에서 다시 계산
    const rows = expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES });
    expect(rows).toHaveLength(24);
    const counts = expectedCounts(rows);
    expect(counts.recommended).toBeGreaterThan(0);
    expect(counts.unknown).toBeGreaterThan(0);
    expect(tab('수거 권장')).toHaveAccessibleName(`수거 권장 ${counts.recommended}`);
    expect(tab('전체')).toHaveAccessibleName(`전체 ${counts.all}`);
    expect(tab('미확인')).toHaveAccessibleName(`미확인 ${counts.unknown}`);
    expect(tab('수거 권장')).toHaveAttribute('aria-selected', 'true');
    expect(within(listRegion()).getByRole('tablist')).toBeInTheDocument();

    const recommended = expectedRecommended(rows);
    expect(recommended.every((row) => USER01_ZONES.includes(row.zone_id))).toBe(true);
    expect(binTableIds()).toEqual(recommended.map((row) => row.bin_id));
    // ③ 표시: 적재율·경보 기준 소수 1자리 %, 초과 폭 부호 %p, 시각 KST 문자열
    expect(binTableRows()).toEqual(recommended.map((row) => expectedRowText(row, USER01_ZONES)));
    for (const row of binTableRows()) {
      expect(row[4]).toMatch(/^\d+\.\d%$/);
      expect(row[6]).toMatch(/^\+\d+\.\d%p$/);
      expect(row[7]).toMatch(KST_PATTERN);
    }
    // 수거 권장 정렬 기준을 글자로 설명한다.
    expect(
      within(listRegion()).getByText(/초과 폭이 큰 순으로, 초과 폭이 같으면 적재율이 높은 순으로 정렬합니다/),
    ).toBeInTheDocument();
    // 수거 권장 탭은 정렬 버튼이 없다(고정 정렬).
    expect(within(listRegion()).queryByRole('button', { name: /적재율/ })).not.toBeInTheDocument();

    // 기준 정보: 기준 기간(종료 시각 제외)·업로드 시각·단위
    expect(binMetaValue('기준 기간')).toBe(
      '2026-11-29 00:00:00 ~ 2026-11-29 12:00:00 (KST, 종료 시각 제외)',
    );
    expect(binMetaValue('결과 업로드 시각')).toContain('최신 상태(bin_latest.xlsx) 2026-11-30 09:30:00');
    expect(binMetaValue('단위')).toContain('%p');
  });

  it('(④) 전체 탭에서 PZ001 시드 처리 중 요청 수거함 행에 "처리 중"이 보인다', async () => {
    const { user } = await openBinList('/bins', mockUser);
    await user.click(tab('전체'));

    await waitFor(() => expect(binTableIds()).toContain(SEED_OPEN_BIN));
    const rows = expectedSorted(
      expectedAllTab(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES })),
      null,
    );
    expect(binTableIds()).toEqual(rows.slice(0, 20).map((row) => row.bin_id));
    const seedRow = binTableRows().find((row) => row[0].endsWith(SEED_OPEN_BIN));
    expect(seedRow?.[9]).toBe('처리 중');
    expect(seedRow?.[1]).toBe('금촌2동 행정복지센터');
    // 다른 행은 처리 중이 아니다.
    expect(binTableRows().filter((row) => row[9] === '처리 중')).toHaveLength(1);
    expect(lastListBody('user')).toMatchObject({ tab: 'all', status: null, sort: null, page: 1 });
  });
});

describe('목록 조작(AC-4)', () => {
  it('(①) 관리자 전체 탭: 상태 "정상"·유형 "투명페트병"·검색어 " 실습 "으로 조회하면 본문과 행이 원본 계산과 같다', async () => {
    const { user, router } = await openBinList('/admin/bins', mockSuperAdmin);
    await user.click(tab('전체'));
    await waitFor(() => expect(lastListBody('admin')).toMatchObject({ tab: 'all' }));

    const group = within(listRegion()).getByRole('group', { name: '상태' });
    await user.click(within(group).getByRole('button', { name: '정상' }));
    expect(within(group).getByRole('button', { name: '정상' })).toHaveAttribute('aria-pressed', 'true');
    await user.selectOptions(within(conditionsRegion()).getByLabelText('수거함 유형'), '투명페트병');
    await user.type(within(conditionsRegion()).getByLabelText('검색어'), ' 실습 ');
    expect(router.state.location.search).toBe('');
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));

    await waitFor(() =>
      expect(lastListBody('admin')).toEqual({
        period_start: DEFAULT_PERIOD,
        zone_id: null,
        bin_type: '투명페트병',
        tab: 'all',
        status: 'normal',
        keyword: '실습',
        sort: null,
        page: 1,
        page_size: 20,
      }),
    );
    const conditionRows = expectedConditionRows(DEFAULT_PERIOD, {
      zoneIds: ALL_ZONES,
      binType: '투명페트병',
      keyword: '실습',
    });
    const expected = expectedSorted(expectedAllTab(conditionRows, 'normal'), null);
    expect(expected.length).toBeGreaterThan(0);
    await waitFor(() => expect(binTableIds()).toEqual(expected.slice(0, 20).map((row) => row.bin_id)));
    expect(binTableRows()).toEqual(expected.slice(0, 20).map((row) => expectedRowText(row, ALL_ZONES)));
    expect(binTableRows().every((row) => row[2] === '투명페트병' && row[3] === '정상')).toBe(true);
    // 건수도 같은 조건(탭·상태 제외)으로 다시 계산한 값
    const counts = expectedCounts(conditionRows);
    expect(tab('전체')).toHaveAccessibleName(`전체 ${counts.all}`);
    expect(within(conditionsRegion()).getByLabelText('검색어')).toHaveValue('실습');
    expect(router.state.location.search).toBe('');
  });

  it('(②) 2쪽에서 적재율 머리글을 누르면 asc, 다시 누르면 desc가 되고 aria-sort가 바뀌며 1쪽으로 간다', async () => {
    const { user, router } = await openBinList('/bins', mockUser);
    await user.click(tab('전체'));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ tab: 'all' }));
    const allRows = expectedAllTab(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES }));
    expect(allRows.length).toBeGreaterThan(10);
    // 전체 탭의 응답을 받은 뒤에 조작한다(그 전에는 수거 권장 탭의 표·페이지 이동이 남아 있다).
    expect(
      await within(listRegion()).findByText(`총 ${allRows.length}개 중 1–${Math.min(20, allRows.length)}`),
    ).toBeInTheDocument();
    await waitForListLoaded();

    // 2쪽에 있다가 정렬을 바꾸면 1쪽으로 간다.
    await user.selectOptions(within(listRegion()).getByLabelText('한 페이지 행 수'), '10');
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ page_size: 10, page: 1 }));
    // 행 수 10의 응답을 받은 뒤에 '다음'을 누른다(쪽 계산은 보이는 응답의 행 수로 한다).
    expect(await within(listRegion()).findByText(`총 ${allRows.length}개 중 1–10`)).toBeInTheDocument();
    await waitForListLoaded();
    await user.click(within(listRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ page_size: 10, page: 2 }));
    expect(
      await within(listRegion()).findByText(`총 ${allRows.length}개 중 11–20`),
    ).toBeInTheDocument();
    expect(within(listRegion()).getByRole('button', { name: '2쪽' })).toHaveAttribute('aria-current', 'page');
    const page2 = expectedSorted(allRows, null).slice(10, 20);
    await waitFor(() => expect(binTableIds()).toEqual(page2.map((row) => row.bin_id)));

    expect(columnHeader(/적재율/)).toHaveAttribute('aria-sort', 'none');
    await user.click(within(listRegion()).getByRole('button', { name: '적재율(%)' }));
    await waitFor(() =>
      expect(lastListBody('user')).toMatchObject({ sort: { key: 'fill_pct', direction: 'asc' }, page: 1 }),
    );
    expect(columnHeader(/적재율/)).toHaveAttribute('aria-sort', 'ascending');
    const asc = expectedSorted(allRows, { key: 'fill_pct', direction: 'asc' });
    await waitFor(() => expect(binTableIds()).toEqual(asc.slice(0, 10).map((row) => row.bin_id)));

    await user.click(within(listRegion()).getByRole('button', { name: '적재율(%)' }));
    await waitFor(() =>
      expect(lastListBody('user')).toMatchObject({ sort: { key: 'fill_pct', direction: 'desc' }, page: 1 }),
    );
    expect(columnHeader(/적재율/)).toHaveAttribute('aria-sort', 'descending');
    const desc = expectedSorted(allRows, { key: 'fill_pct', direction: 'desc' });
    await waitFor(() => expect(binTableIds()).toEqual(desc.slice(0, 10).map((row) => row.bin_id)));
    expect(within(listRegion()).getByText(`총 ${allRows.length}개 중 1–10`)).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('(③) 행 수를 10으로 바꾸면 page_size 10·page 1, "다음"을 누르면 page 2와 "총 N개 중 11–20"이 보인다', async () => {
    const { user, router } = await openBinList('/bins', mockUser);
    await user.click(tab('전체'));
    const allRows = expectedAllTab(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES }));
    await within(listRegion()).findByText(`총 ${allRows.length}개 중 1–20`);

    await user.selectOptions(within(listRegion()).getByLabelText('한 페이지 행 수'), '10');
    await waitFor(() =>
      expect(lastListBody('user')).toMatchObject({ tab: 'all', page_size: 10, page: 1 }),
    );
    expect(await within(listRegion()).findByText(`총 ${allRows.length}개 중 1–10`)).toBeInTheDocument();
    await waitForListLoaded();
    expect(within(listRegion()).getByRole('button', { name: '이전' })).toBeDisabled();

    await user.click(within(listRegion()).getByRole('button', { name: '다음' }));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ page_size: 10, page: 2 }));
    expect(await within(listRegion()).findByText(`총 ${allRows.length}개 중 11–20`)).toBeInTheDocument();
    expect(binTableRows()).toHaveLength(10);
    expect(router.state.location.search).toBe('');
  });

  it('(③) 새 행 수를 불러오는 동안 "총 N개 중 a–b"와 이전·다음은 보이는 표(직전 응답)와 맞고, 선택란은 새 값이다', async () => {
    const { user } = await openBinList('/bins', mockUser);
    await user.click(tab('전체'));
    const allRows = expectedAllTab(expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES }));
    expect(allRows.length).toBeGreaterThan(10);
    const firstPageLast = Math.min(20, allRows.length);
    await within(listRegion()).findByText(`총 ${allRows.length}개 중 1–${firstPageLast}`);
    await waitForListLoaded();

    // 다음 list 응답을 붙잡아 둔다(풀면 기본 목 핸들러로 넘긴다).
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(apiUrl(BIN_PATHS.user.list), async () => {
        await gate;
        return undefined;
      }),
    );
    await user.selectOptions(within(listRegion()).getByLabelText('한 페이지 행 수'), '10');
    await waitFor(() => expect(listRegion()).toHaveAttribute('aria-busy', 'true'));

    // 불러오는 동안: 선택란은 10, 표·요약·페이지 이동은 직전 응답(행 수 20) 그대로
    expect(within(listRegion()).getByLabelText('한 페이지 행 수')).toHaveValue('10');
    expect(binTableRows()).toHaveLength(firstPageLast);
    expect(within(listRegion()).getByText(`총 ${allRows.length}개 중 1–${firstPageLast}`)).toBeInTheDocument();
    expect(within(listRegion()).queryByText(`총 ${allRows.length}개 중 1–10`)).not.toBeInTheDocument();
    const pagesOfShown = Math.ceil(allRows.length / 20);
    expect(within(listRegion()).getAllByRole('button', { name: /^\d+쪽$/ })).toHaveLength(pagesOfShown);
    if (pagesOfShown === 1) {
      expect(within(listRegion()).getByRole('button', { name: '다음' })).toBeDisabled();
    }

    release();
    expect(await within(listRegion()).findByText(`총 ${allRows.length}개 중 1–10`)).toBeInTheDocument();
    await waitForListLoaded();
    expect(binTableRows()).toHaveLength(10);
    expect(lastListBody('user')).toMatchObject({ tab: 'all', page_size: 10, page: 1 });
    expect(within(listRegion()).getAllByRole('button', { name: /^\d+쪽$/ })).toHaveLength(
      Math.ceil(allRows.length / 10),
    );
    expect(within(listRegion()).getByRole('button', { name: '다음' })).toBeEnabled();
  });

  it('(④) 미확인 탭 행은 상태 "미확인", 적재율·초과 폭 "—"이고 0.0%가 없다', async () => {
    const { user, router } = await openBinList('/bins', mockUser);
    await user.click(tab('미확인'));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ tab: 'unknown', status: null, sort: null }));

    const unknown = expectedSorted(
      expectedConditionRows(DEFAULT_PERIOD, { zoneIds: USER01_ZONES }).filter((row) => row.over === null),
      null,
    );
    expect(unknown.length).toBeGreaterThan(0);
    await waitFor(() => expect(binTableIds()).toEqual(unknown.map((row) => row.bin_id)));
    for (const row of binTableRows()) {
      expect(row[3]).toBe('미확인');
      expect(row[4]).toBe('—');
      expect(row[6]).toBe('—');
      expect(row[7]).toBe('—');
    }
    // 경보 기준(예: 80.0%)이 아닌 0.0%(앞에 숫자가 없는 0)가 없다.
    expect(listRegion().textContent).not.toMatch(/(^|[^\d.])0\.0%/);
    expect(
      within(listRegion()).getByText(/마지막 수거 이후 측정이 없어 적재율과 초과 여부를 확인할 수 없는/),
    ).toBeInTheDocument();
    // 미확인 탭은 값이 없는 열(적재율·초과 폭·측정 시각)로 정렬하지 않는다.
    expect(within(listRegion()).queryByRole('button', { name: '적재율(%)' })).not.toBeInTheDocument();
    expect(within(listRegion()).getByRole('button', { name: '최근 수거 시각' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('(⑤) 검색어 51자는 입력란 오류이고 list를 더 부르지 않는다', async () => {
    const { user, router } = await openBinList('/bins', mockUser);
    const before = binsCalls('user').list;
    const keyword = within(conditionsRegion()).getByLabelText('검색어');

    fireEvent.change(keyword, { target: { value: 'a'.repeat(51) } });
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));

    expect(keyword).toHaveAttribute('aria-invalid', 'true');
    expect(fieldErrorOf(keyword)).toHaveTextContent('검색어는 50자 이하로 입력해 주세요.');
    expect(keyword).toHaveFocus();
    await settle();
    expect(binsCalls('user').list).toBe(before);

    // 50자(앞뒤 공백 제외)는 통과한다.
    fireEvent.change(keyword, { target: { value: ` ${'b'.repeat(50)} ` } });
    await user.click(within(conditionsRegion()).getByRole('button', { name: '조회' }));
    await waitFor(() => expect(lastListBody('user')).toMatchObject({ keyword: 'b'.repeat(50), page: 1 }));
    expect(fieldErrorOf(keyword)).toBeNull();
    expect(router.state.location.search).toBe('');
  });

  it.each([
    ['keyword', '검색어', '검색어를 확인해 주세요.'],
    ['zone_id', '구역', '조회할 수 없는 구역입니다.'],
  ])('(⑤) 서버 400 field %s는 해당 입력란(%s)에 붙는다', async (field, label, message) => {
    server.use(
      http.post(apiUrl(BIN_PATHS.user.list), async ({ request }) => {
        mockDb.recordCall(binsCallKey('user', 'list'), await request.clone().json());
        return HttpResponse.json({ code: 'VALIDATION_ERROR', message, field }, { status: 400 });
      }),
    );
    mockDb.signIn(mockUser);
    const { router } = renderApp('/bins');

    const region = await screen.findByRole('region', { name: '조회 조건' }, { timeout: 5000 });
    const input = within(region).getByLabelText(label);
    await waitFor(() => expect(fieldErrorOf(input)).toHaveTextContent(message));
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(within(conditionsRegion()).getByRole('alert')).toHaveTextContent('입력값을 확인해 주세요.');
    expect(within(listRegion()).getByText('조회 조건을 확인한 뒤 다시 조회해 주세요.')).toBeInTheDocument();
    expect(screen.queryByText('데이터를 불러오지 못했습니다')).not.toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });
});
