import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { isTransientError } from '../../api/errors';
import type { ApiError, DashboardBin, DashboardBinHourly } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormSelectField } from '../../components/form/FormSelectField';
import { DASHBOARD_MESSAGES } from './dashboardMessages';
import { binLabel, formatClockKst, zoneLabel } from './format';
import { BinHourlyChart } from './HourlyChart';

export interface BinHourlyQueryState {
  /** 현재 선택 수거함의 응답(수거함·기간이 바뀌면 새 응답 전까지 없다) */
  data: DashboardBinHourly | undefined;
  error: ApiError | null;
  isFetching: boolean;
  /** 이 응답을 마지막으로 성공해 불러온 시각(epoch 밀리초). 다시 불러오기가 실패해도 바뀌지 않는다. */
  lastLoadedAt: number | undefined;
  onRetry: () => void;
}

interface BinHourlyCardProps {
  periodStart: string;
  bins: readonly DashboardBin[];
  zoneNames: ReadonlyMap<string, string>;
  selectedBinId: string | null;
  onSelectBin: (binId: string) => void;
  query: BinHourlyQueryState;
  /**
   * 선택 수거함 상세로 가는 연결(결과 탐색, S4). 수거함 메뉴 권한이 없으면 넘기지 않아 링크를 숨긴다.
   * onOpen은 이동 전에 목록 조건(대시보드 기간·그 수거함의 구역)을 맞춘다.
   */
  detailLink?: { pathFor: (binId: string) => string; onOpen: (bin: DashboardBin) => void };
}

/** 같은 구역 표시명끼리 묶는다(optgroup). 목록 순서(zone_id, bin_id)를 그대로 따른다. */
function groupByZone(bins: readonly DashboardBin[], zoneNames: ReadonlyMap<string, string>) {
  const groups: { zoneId: string; label: string; bins: DashboardBin[] }[] = [];
  for (const bin of bins) {
    const last = groups.at(-1);
    if (last && last.zoneId === bin.zone_id) last.bins.push(bin);
    else groups.push({ zoneId: bin.zone_id, label: zoneLabel(zoneNames, bin), bins: [bin] });
  }
  return groups;
}

/** 다시 불러오기 실패 안내. 이 차트를 마지막으로 불러온 시각을 함께 보인다. */
function staleBinMessage(lastLoadedAt: number | undefined): string {
  if (lastLoadedAt === undefined) return DASHBOARD_MESSAGES.staleLoadFailed;
  return `${DASHBOARD_MESSAGES.staleLoadFailed} (${DASHBOARD_MESSAGES.chartLoadedAt} ${formatClockKst(lastLoadedAt)})`;
}

/**
 * 차트 2 '선택 수거함의 시간대별 평균 적재율'(R-10·R-11). 수거함을 바꾸면 '조회' 없이 바로 다시 부른다.
 * 불러오기·오류·빈 결과는 이 카드 안에서만 보여 주고 다른 영역에 영향을 주지 않는다.
 */
export function BinHourlyCard({
  periodStart,
  bins,
  zoneNames,
  selectedBinId,
  onSelectBin,
  query,
  detailLink,
}: BinHourlyCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldError =
    query.error && !isTransientError(query.error) && query.error.field === 'bin_id'
      ? query.error.message
      : undefined;

  const selectedBin = bins.find((bin) => bin.bin_id === selectedBinId) ?? null;

  let content: ReactNode;
  if (bins.length === 0 || !selectedBinId) {
    content = <p className="dashboard-notice">{DASHBOARD_MESSAGES.noData}</p>;
  } else if (query.data) {
    // 성공한 뒤 다시 불러오기(1분 자동·지금 새로 고침)가 실패하면 마지막 성공 차트·표와 그 시각을 그대로 두고
    // 이 카드 안에 오류 안내와 다시 시도를 보인다(R-10·R-13 ⑦). 다른 영역에는 영향을 주지 않는다.
    content = (
      <>
        {query.error && (
          <ErrorNotice
            message={staleBinMessage(query.lastLoadedAt)}
            onRetry={query.onRetry}
            retrying={query.isFetching}
          />
        )}
        <BinHourlyChart bin={query.data.bin} points={query.data.points} periodStart={periodStart} />
      </>
    );
  } else if (query.error && fieldError) {
    content = <p className="dashboard-notice">{DASHBOARD_MESSAGES.checkConditions}</p>;
  } else if (query.error) {
    content = <ErrorNotice onRetry={query.onRetry} retrying={query.isFetching} />;
  } else {
    content = <DelayedSpinner label="수거함 추이를 불러오는 중입니다" />;
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>선택 수거함의 시간대별 평균 적재율</h2>
      {bins.length > 0 && selectedBinId && (
        <div className="bin-select">
          <FormSelectField
            id={`${idPrefix}-bin`}
            label="수거함"
            value={selectedBinId}
            error={fieldError}
            onChange={(event) => onSelectBin(event.target.value)}
          >
            {groupByZone(bins, zoneNames).map((group) => (
              <optgroup key={group.zoneId} label={group.label}>
                {group.bins.map((bin) => (
                  <option key={bin.bin_id} value={bin.bin_id}>
                    {binLabel(bin)}
                  </option>
                ))}
              </optgroup>
            ))}
          </FormSelectField>
          {detailLink && selectedBin && (
            <Link
              className="bin-select__link"
              to={detailLink.pathFor(selectedBin.bin_id)}
              onClick={() => detailLink.onOpen(selectedBin)}
            >
              이 수거함 상세 보기
            </Link>
          )}
        </div>
      )}
      {content}
    </section>
  );
}
