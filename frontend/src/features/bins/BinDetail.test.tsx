import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockDb } from '../../mocks/db';
import { mockSuperAdmin, mockUser } from '../../mocks/fixtures';
import {
  binMetaValue,
  binsCalls,
  dash,
  definitionEntries,
  detailBodies,
  latestRowOf,
  openBinDetail,
  openBinList,
  pctText,
  ppText,
  relaxBinsAsyncTimeout,
  SEED_OPEN_BIN,
  tab,
} from '../../test/bins';
import { chartTableRows, DEFAULT_PERIOD, FIRST_LOAD_TIMEOUT_MS, resultSetOf, sectionByTitle } from '../../test/dashboard';
import { renderApp, waitForPath } from '../../test/renderApp';

relaxBinsAsyncTimeout();

const HOURLY_CARD = '시간대별 평균 적재율';
const HOURS = Array.from({ length: 12 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);
/** 앞에 숫자가 없는 0.0%(경보 기준 80.0% 같은 값은 제외) */
const ZERO_PERCENT = /(^|[^\d.])0\.0%/;

function sensorEntries() {
  return definitionEntries(sectionByTitle('센서 최신 상태'));
}

/** 원본 bin_hourly 행에서 다시 만든 '표로 보기' 행 */
function expectedHourlyRows(periodStart: string, binId: string): string[][] {
  const points = resultSetOf(periodStart).hourly.filter((row) => row.bin_id === binId);
  return HOURS.map((hour) => {
    const point = points.find((row) => row.hour_start.slice(11, 16) === hour);
    return point
      ? [hour, String(point.measurement_count), String(point.over_count), pctText(point.avg_fill_pct)]
      : [hour, '관측 없음'];
  });
}

describe('수거함 상세(AC-6)', () => {
  it('(①②) 목록 행 링크로 /bins/B001에 가고, detail 본문·센서 값·12개 시간대 표가 원본 행과 같다', async () => {
    const { user, router } = await openBinList('/bins', mockUser);
    await user.click(tab('전체'));
    const link = await screen.findByRole('link', { name: /B001/ });
    await user.click(link);

    await waitForPath(router, '/bins/B001');
    const raw = latestRowOf(DEFAULT_PERIOD, 'B001');
    expect(
      await screen.findByRole('heading', { level: 1, name: `${raw.bin_name} (B001)` }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    expect(detailBodies('user')).toEqual([{ period_start: DEFAULT_PERIOD, bin_id: 'B001' }]);
    expect(binsCalls('admin').detail).toBe(0);
    expect(router.state.location.search).toBe('');

    // ① 센서 최신 상태: 원본 행에서 다시 만든 값
    expect(raw.fill_pct).not.toBeNull();
    const excess = Math.round(((raw.fill_pct as number) - raw.threshold_pct) * 100) / 100;
    expect(sensorEntries()).toEqual([
      ['상태', raw.is_over_threshold === 1 ? '초과' : '정상'],
      ['적재율', pctText(raw.fill_pct)],
      ['경보 기준', pctText(raw.threshold_pct)],
      ['초과 폭', ppText(excess)],
      ['측정 시각', raw.measured_at ?? dash],
      ['최근 수거 시각', raw.last_collected_at ?? dash],
    ]);
    expect(binMetaValue('구역')).toBe(raw.zone_name);
    expect(binMetaValue('유형')).toBe(raw.bin_type);
    expect(binMetaValue('기준 기간')).toBe('2026-11-29 00:00:00 ~ 2026-11-29 12:00:00 (KST, 종료 시각 제외)');
    expect(binMetaValue('결과 업로드 시각')).toContain('2026-11-30 09:30:00');

    // ② 시간대 표 12행, 관측 없는 시간대는 '관측 없음'
    const rows = chartTableRows(HOURLY_CARD);
    expect(rows).toHaveLength(12);
    expect(rows).toEqual(expectedHourlyRows(DEFAULT_PERIOD, 'B001'));
    expect(rows.some((row) => row[1] === '관측 없음')).toBe(true);
    expect(rows.find((row) => row[0] === '02:00')).toEqual(['02:00', '관측 없음']);

    // 사용자 상세에는 점검 요청 폼과 내 요청 목록이 있다.
    const inspection = sectionByTitle('점검 요청');
    expect(within(inspection).getByRole('textbox', { name: /요청 사유/ })).toBeInTheDocument();
    expect(within(inspection).getByRole('heading', { name: '내 점검 요청' })).toBeInTheDocument();
  });

  it('(③) 미확인 수거함(B003) 상세는 미확인 설명을 보이고 0.0%가 없다', async () => {
    const raw = latestRowOf(DEFAULT_PERIOD, 'B003');
    expect(raw.is_over_threshold).toBeNull();
    await openBinDetail('/bins/B003', mockUser);

    expect(
      await screen.findByText('마지막 수거 이후 측정이 없어 상태를 확인할 수 없습니다.', {}, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    expect(sensorEntries()).toEqual([
      ['상태', '미확인'],
      ['적재율', dash],
      ['경보 기준', pctText(raw.threshold_pct)],
      ['초과 폭', dash],
      ['측정 시각', dash],
      ['최근 수거 시각', raw.last_collected_at ?? dash],
    ]);
    expect(document.body.textContent).not.toMatch(ZERO_PERCENT);
    expect(chartTableRows(HOURLY_CARD)).toEqual(expectedHourlyRows(DEFAULT_PERIOD, 'B003'));
  });

  it.each([
    ['담당 밖(PZ003의 B017)', '/bins/B017', 'B017'],
    ['없는 ID', '/bins/B999', 'B999'],
  ])('(④) %s를 직접 열면 "수거함을 찾을 수 없습니다."와 목록 링크가 보인다', async (_label, path, binId) => {
    const { router } = await openBinDetail(path, mockUser);

    expect(
      await screen.findByText('수거함을 찾을 수 없습니다.', {}, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '수거함 목록으로 이동' })).toHaveAttribute('href', '/bins');
    expect(detailBodies('user')).toEqual([{ period_start: DEFAULT_PERIOD, bin_id: binId }]);
    expect(screen.queryByRole('region', { name: '센서 최신 상태' })).not.toBeInTheDocument();
    expect(screen.queryByText('데이터를 불러오지 못했습니다')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe(path);
  });

  it('(⑤) mock-superadmin은 /admin/bins/B017(PZ003)을 관리자 API로 열고, 폼·내 요청 없이 처리 중 여부와 조치 요청 관리 링크를 본다', async () => {
    await openBinDetail('/admin/bins/B017', mockSuperAdmin);
    const raw = latestRowOf(DEFAULT_PERIOD, 'B017');
    expect(raw.zone_id).toBe('PZ003');

    expect(
      await screen.findByRole('heading', { level: 1, name: `${raw.bin_name} (B017)` }, { timeout: FIRST_LOAD_TIMEOUT_MS }),
    ).toBeInTheDocument();
    expect(detailBodies('admin')).toEqual([{ period_start: DEFAULT_PERIOD, bin_id: 'B017' }]);
    expect(binsCalls('user')).toEqual({ filters: 0, list: 0, detail: 0, inspection: 0 });

    const inspection = sectionByTitle('점검 요청');
    expect(within(inspection).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(inspection).queryByRole('button', { name: '점검 요청' })).not.toBeInTheDocument();
    expect(within(inspection).queryByRole('heading', { name: '내 점검 요청' })).not.toBeInTheDocument();
    expect(within(inspection).getByText('처리 중인 점검 요청 없음')).toBeInTheDocument();
    expect(within(inspection).getByRole('link', { name: '조치 요청 관리 화면으로 이동' })).toHaveAttribute(
      'href',
      '/admin/requests',
    );
    expect(screen.getByRole('link', { name: '목록으로' })).toHaveAttribute('href', '/admin/bins');
  });

  it('(⑤) 관리자 상세에서 시드 처리 중 요청이 있는 수거함은 "처리 중인 점검 요청 있음"이다', async () => {
    await openBinDetail(`/admin/bins/${SEED_OPEN_BIN}`, mockSuperAdmin);

    const inspection = await screen.findByRole('region', { name: '점검 요청' }, { timeout: FIRST_LOAD_TIMEOUT_MS });
    expect(within(inspection).getByText('처리 중인 점검 요청 있음')).toBeInTheDocument();
    expect(within(inspection).queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('(⑥) 사용자가 /admin/bins/B001을 열면 권한 없음 화면이고 수거함 API를 부르지 않는다', async () => {
    mockDb.signIn(mockUser);
    renderApp('/admin/bins/B001');

    expect(await screen.findByRole('heading', { name: '권한 없음' })).toBeInTheDocument();
    await waitFor(() => expect(binsCalls('admin')).toEqual({ filters: 0, list: 0, detail: 0, inspection: 0 }));
    expect(binsCalls('user').detail).toBe(0);
  });
});
