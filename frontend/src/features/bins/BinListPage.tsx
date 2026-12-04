import { skipToken } from '@reduxjs/toolkit/query/react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { NavigationType, useLocation, useNavigationType } from 'react-router';
import { isTransientError, toApiError } from '../../api/errors';
import type {
  ApiError,
  BinListCounts,
  BinListResponse,
  BinListTab,
  BinStatusFilter,
} from '../../api/types';
import { useAppDispatch, useAppSelector } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { ListPagination } from '../../components/ListPagination';
import type { Area } from '../../routes/paths';
import { DASHBOARD_MESSAGES } from '../dashboard/dashboardMessages';
import { selectDashboardConditions } from '../dashboard/dashboardSlice';
import { formatCount, zoneDisplayNames } from '../dashboard/format';
import { PeriodMetaItem, UploadMetaItem } from '../dashboard/ResultMeta';
import { BinListConditionsCard, type BinListQuery } from './BinListConditionsCard';
import { useBinFiltersQuery, useBinListQuery, type BinListArgs } from './binsApi';
import { BINS_MESSAGES } from './binsMessages';
import {
  binListInitialized,
  binListLeftForDetail,
  binListPageSelected,
  binListPageSizeSelected,
  binListQueryApplied,
  binListRestored,
  binListSortSelected,
  binListStatusSelected,
  binListTabSelected,
  isBinListReturnState,
  selectBinListConditions,
  selectBinListRestore,
  type BinListConditions,
} from './binsSlice';
import { BinTable } from './BinTable';

/** 다시 열면(마운트) 같은 조건으로 바로 다시 부른다(상세에서 돌아올 때 '처리 중' 표시 갱신). */
const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

const TABS: readonly { tab: BinListTab; label: string; description: string }[] = [
  { tab: 'recommended', label: '수거 권장', description: BINS_MESSAGES.tabRecommendedDescription },
  { tab: 'all', label: '전체', description: BINS_MESSAGES.tabAllDescription },
  { tab: 'unknown', label: '미확인', description: BINS_MESSAGES.tabUnknownDescription },
];

const STATUS_OPTIONS: readonly { value: BinStatusFilter | null; label: string }[] = [
  { value: null, label: '전체' },
  { value: 'over', label: '초과' },
  { value: 'normal', label: '정상' },
];

function errorOf(error: unknown): ApiError | null {
  return error ? toApiError(error) : null;
}

/** 입력란·조건으로 고칠 수 있는 오류(400)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function isConditionError(error: ApiError | null): boolean {
  return error !== null && !isTransientError(error) && error.status === 400;
}

/** 적용된 조건 → list 본문. 상태 필터는 전체 탭에서만, 정렬은 수거 권장 탭에서 보내지 않는다. */
function toListArgs(area: Area, conditions: BinListConditions): BinListArgs {
  return {
    area,
    period_start: conditions.periodStart,
    zone_id: conditions.zoneId,
    bin_type: conditions.binType,
    tab: conditions.tab,
    status: conditions.tab === 'all' ? conditions.status : null,
    keyword: conditions.keyword,
    sort: conditions.tab === 'recommended' ? null : conditions.sort,
    page: conditions.page,
    size: conditions.pageSize,
  };
}

interface BinTabsProps {
  idPrefix: string;
  active: BinListTab;
  /**
   * 건수를 모르면(불러오는 중·결과 없음) null이고 건수를 붙이지 않는다. 조회 결과에서 집계된 실제 0은
   * 0으로 보인다(명세 4절 '빈 조회 결과').
   */
  counts: BinListCounts | null;
  onSelect: (tab: BinListTab) => void;
}

function tabId(idPrefix: string, tab: BinListTab): string {
  return `${idPrefix}-tab-${tab}`;
}

/** 탭 3개(수거 권장·전체·미확인)와 건수. 좌우 화살표·Home·End로 옮긴다. */
function BinTabs({ idPrefix, active, counts, onSelect }: BinTabsProps) {
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const nextTab = TABS[next].tab;
    onSelect(nextTab);
    document.getElementById(tabId(idPrefix, nextTab))?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label="수거함 목록 구분">
      {TABS.map(({ tab, label }, index) => (
        <button
          key={tab}
          type="button"
          role="tab"
          id={tabId(idPrefix, tab)}
          className="tab"
          aria-selected={tab === active}
          aria-controls={`${idPrefix}-panel`}
          tabIndex={tab === active ? 0 : -1}
          onClick={() => onSelect(tab)}
          onKeyDown={(event) => handleKeyDown(event, index)}
        >
          {label}
          {counts && (
            <>
              {' '}
              <span className="tab__count">{formatCount(counts[tab])}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}

function StatusFilter({
  value,
  onChange,
}: {
  value: BinStatusFilter | null;
  onChange: (value: BinStatusFilter | null) => void;
}) {
  const labelId = useId();
  return (
    <div className="status-filter" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="status-filter__label">
        상태
      </span>
      {STATUS_OPTIONS.map((option) => (
        <button
          key={option.label}
          type="button"
          className="button button--secondary button--small"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 기준 정보: 기준 기간(종료 시각 제외)·결과 업로드 시각·단위 */
function ListMeta({ periodStart, list }: { periodStart: string; list: BinListResponse | undefined }) {
  return (
    <dl className="dashboard-meta">
      <PeriodMetaItem periodStart={periodStart} periodEnd={list?.period_end} />
      <UploadMetaItem files={list?.result?.files ?? []} />
      <div className="dashboard-meta__item">
        <dt>단위</dt>
        <dd>적재율·경보 기준 %, 초과 폭 %p(적재율 − 경보 기준), 시각 KST</dd>
      </div>
    </dl>
  );
}

/**
 * 수거함 목록(S4). 사용자 `/bins`와 관리자 `/admin/bins`가 같은 컴포넌트를 쓰고 영역만 다르다.
 * 순서: 제목·기준 정보 → 조회 조건 → 탭(건수)·탭 설명·상태 필터 → 표 → 행 수·페이지 이동.
 * 조건은 영역별 Redux 상태로 보관하고 URL에 담지 않는다(F3). 상세에서 돌아오면 같은 조건으로 다시 부르고
 * 방금 본 수거함 링크에 초점을 두며 떠날 때의 세로 스크롤 위치로 되돌린다(명세 7.4).
 */
export function BinListPage({ area }: { area: Area }) {
  const dispatch = useAppDispatch();
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const listTitleId = `${idPrefix}-list-title`;
  const listRef = useRef<HTMLElement>(null);
  const conditions = useAppSelector((state) => selectBinListConditions(state, area));
  const restore = useAppSelector((state) => selectBinListRestore(state, area));
  const dashboardConditions = useAppSelector((state) => selectDashboardConditions(state, area));
  const navigationType = useNavigationType();
  const location = useLocation();

  const filtersQuery = useBinFiltersQuery(area, QUERY_OPTIONS);
  const filters = filtersQuery.data;
  const hasZones = filters ? !(filters.scope === 'assigned' && filters.zones.length === 0) : false;
  const hasPeriods = (filters?.periods.length ?? 0) > 0;
  const active = conditions && filters && hasZones && hasPeriods ? conditions : null;

  // 처음 열면 같은 영역 대시보드의 적용 기간·구역, 없으면 기본 기간(R3)과 전체 구역으로 시작한다(R-6).
  useEffect(() => {
    if (!filters || conditions || !hasZones || !hasPeriods) return;
    dispatch(
      binListInitialized({
        area,
        periodStart:
          dashboardConditions?.periodStart ??
          filters.default_period_start ??
          filters.periods[0].period_start,
        zoneId: dashboardConditions ? dashboardConditions.zoneId : null,
      }),
    );
  }, [area, conditions, dashboardConditions, dispatch, filters, hasPeriods, hasZones]);

  const listArgs = active ? toListArgs(area, active) : skipToken;
  const listQuery = useBinListQuery(listArgs, QUERY_OPTIONS);
  const list = listQuery.currentData;
  // 탭·정렬·쪽을 바꿔 새 조건을 불러오는 동안에는 직전 표를 그대로 두어(aria-busy) 누른 버튼의 초점을 잃지 않게 한다.
  const shownList = list ?? (listQuery.isFetching ? listQuery.data : undefined);
  const listError = errorOf(listQuery.error);

  // 상세에서 '목록으로'나 브라우저 뒤로 가기로 돌아왔으면 목록이 보인 뒤 방금 본 수거함 링크에 초점을 두고
  // 떠날 때의 스크롤로 되돌린다(R-8). 이 화면을 열 때(마운트)의 복원 정보만 쓴다. 링크를 누른 직후 아직 남아 있는
  // 이 화면이 되돌리면 안 된다. 메뉴 등 다른 길로 열었으면 되돌리지 않고 남은 복원 정보를 버린다.
  const [entry] = useState(() => {
    const returning =
      navigationType === NavigationType.Pop || isBinListReturnState(location.state);
    return { restore: returning ? restore : null, discard: !returning && restore !== null };
  });
  const restoreOnMount = entry.restore;
  useEffect(() => {
    if (entry.discard) dispatch(binListRestored({ area }));
  }, [area, dispatch, entry]);
  const restoredRef = useRef(false);
  useEffect(() => {
    if (!restoreOnMount || restoredRef.current || !list) return;
    restoredRef.current = true;
    const links = listRef.current?.querySelectorAll<HTMLAnchorElement>('a[data-bin-id]') ?? [];
    const link = Array.from(links).find((element) => element.dataset.binId === restoreOnMount.binId);
    link?.focus({ preventScroll: true });
    window.scrollTo(0, restoreOnMount.scrollY);
    dispatch(binListRestored({ area }));
  }, [area, dispatch, list, restoreOnMount]);

  const zoneNames = useMemo(() => zoneDisplayNames(filters?.zones ?? []), [filters]);

  function applyQuery(query: BinListQuery) {
    if (!active) return;
    const unchanged =
      query.periodStart === active.periodStart &&
      query.zoneId === active.zoneId &&
      query.binType === active.binType &&
      query.keyword === active.keyword &&
      active.page === 1;
    if (unchanged) {
      // 같은 조건으로 다시 조회하면 지금 값을 다시 부른다.
      void listQuery.refetch();
      return;
    }
    dispatch(binListQueryApplied({ area, ...query }));
  }

  function openBin(binId: string) {
    dispatch(binListLeftForDetail({ area, binId, scrollY: window.scrollY }));
  }

  let loading = false;
  let content: ReactNode = null;
  if (!filters) {
    if (filtersQuery.isError) {
      content = (
        <ErrorNotice onRetry={() => void filtersQuery.refetch()} retrying={filtersQuery.isFetching} />
      );
    } else {
      loading = true;
    }
  } else if (!hasZones || !hasPeriods) {
    // 담당 구역이 없거나(K6) 반영된 결과가 없으면 안내만 보이고 list를 부르지 않는다.
    content = (
      <p className="dashboard-notice dashboard-notice--block">
        {hasZones ? DASHBOARD_MESSAGES.noResults : DASHBOARD_MESSAGES.noZones}
      </p>
    );
  } else if (!active) {
    loading = true;
  } else {
    const result = shownList?.result ?? null;
    // 기준 정보는 적용된 기간의 응답일 때만 쓴다(직전 응답이 다른 기간이면 업로드 시각을 섞지 않는다).
    const metaList = shownList?.period_start === active.periodStart ? shownList : undefined;
    const currentTab = TABS.find((item) => item.tab === active.tab) ?? TABS[0];
    const noData = <p className="dashboard-notice dashboard-notice--block">{DASHBOARD_MESSAGES.noData}</p>;

    let dataArea: ReactNode;
    if (shownList) {
      if (!result) {
        dataArea = noData;
      } else {
        dataArea = (
          <>
            {result.total === 0 ? (
              noData
            ) : (
              <BinTable
                area={area}
                tab={active.tab}
                rows={result.items}
                sort={active.tab === 'recommended' ? null : active.sort}
                zoneNames={zoneNames}
                onSort={(sort) => dispatch(binListSortSelected({ area, sort }))}
                onOpenBin={openBin}
              />
            )}
            <ListPagination
              total={result.total}
              page={result.page}
              pageSize={result.size}
              unit="개"
              selectedPageSize={active.pageSize}
              onPage={(page) => dispatch(binListPageSelected({ area, page }))}
              onPageSize={(pageSize) => dispatch(binListPageSizeSelected({ area, pageSize }))}
            />
          </>
        );
      }
    } else if (isConditionError(listError)) {
      dataArea = <p className="dashboard-notice">{DASHBOARD_MESSAGES.checkConditions}</p>;
    } else if (listError) {
      dataArea = <ErrorNotice onRetry={() => void listQuery.refetch()} retrying={listQuery.isFetching} />;
    } else {
      dataArea = <DelayedSpinner label={BINS_MESSAGES.listLoading} />;
    }

    content = (
      <>
        <ListMeta periodStart={active.periodStart} list={metaList} />
        <BinListConditionsCard
          zones={filters.zones}
          zoneNames={zoneNames}
          periods={filters.periods}
          binTypes={filters.bin_types}
          conditions={active}
          serverError={isConditionError(listError) ? listError : null}
          onApply={applyQuery}
        />
        <section
          className="dashboard-card bin-list"
          aria-labelledby={listTitleId}
          aria-busy={listQuery.isFetching}
          ref={listRef}
        >
          <h2 id={listTitleId} className="visually-hidden">
            수거함 목록
          </h2>
          <BinTabs
            idPrefix={idPrefix}
            active={active.tab}
            counts={result?.counts ?? null}
            onSelect={(tab) => dispatch(binListTabSelected({ area, tab }))}
          />
          <div
            className="tab-panel"
            role="tabpanel"
            id={`${idPrefix}-panel`}
            aria-labelledby={tabId(idPrefix, active.tab)}
          >
            <p className="tab-panel__description">{currentTab.description}</p>
            {active.tab === 'all' && (
              <StatusFilter
                value={active.status}
                onChange={(status) => dispatch(binListStatusSelected({ area, status }))}
              />
            )}
            {dataArea}
          </div>
        </section>
      </>
    );
  }

  return (
    <section className="page page--dashboard page--bins" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{BINS_MESSAGES.listTitle}</h1>
      </div>
      {content}
      {loading && <DelayedSpinner label={BINS_MESSAGES.listLoading} />}
    </section>
  );
}
