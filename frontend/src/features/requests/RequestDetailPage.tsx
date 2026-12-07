import { useId, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { toApiError } from '../../api/errors';
import type { AdminInspectionHistoryItem, AdminInspectionRequestDetail } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { StatusBadge } from '../../components/StatusBadge';
import { ADMIN_REQUESTS_PATH } from '../../routes/paths';
import { BinTypeLabel } from '../bins/BinTypeLabel';
import {
  BIN_STATUS_LABELS,
  BIN_STATUS_TONES,
  binStatusOf,
  INSPECTION_RESULT_LABELS,
  INSPECTION_STATUS_LABELS,
} from '../bins/binLabels';
import {
  binLabel,
  formatExcessPct,
  formatPercent,
  formatPeriodRange,
  NO_VALUE,
  zoneDisplayNames,
  zoneLabel,
} from '../dashboard/format';
import { useAdminZonesQuery } from '../members/membersApi';
import { useRequestMenuActions } from './requestAccess';
import { memberLabel } from './requestRules';
import { useRequestDetailQuery } from './requestsApi';
import { REQUESTS_MESSAGES } from './requestsMessages';
import { REQUEST_LIST_RETURN_STATE } from './requestsSlice';
import { RequestStatusCard } from './RequestStatusCard';
import { RequestStatusLabel } from './RequestStatusLabel';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

const ACTION_LABELS: Record<AdminInspectionHistoryItem['action'], string> = {
  CREATE: '등록',
  STATUS_CHANGE: '상태 변경',
};

interface CardProps {
  title: string;
  className?: string;
  children: ReactNode;
}

function Card({ title, className, children }: CardProps) {
  const titleId = useId();
  return (
    <section className={className ? `dashboard-card ${className}` : 'dashboard-card'} aria-labelledby={titleId}>
      <h2 id={titleId}>{title}</h2>
      {children}
    </section>
  );
}

/** 요청 정보: 수거함·구역(요청 당시)·요청자·요청 사유·요청 시각·상태·처리 결과·처리 사유·처리자·처리 시각 */
function RequestInfoCard({ detail, zoneText }: { detail: AdminInspectionRequestDetail; zoneText: string }) {
  return (
    <Card title="요청 정보">
      <dl className="definition-grid request-info">
        <dt>수거함</dt>
        <dd>{binLabel(detail)}</dd>
        <dt>구역(요청 당시)</dt>
        <dd>{zoneText}</dd>
        <dt>요청자</dt>
        <dd>{memberLabel(detail.requester)}</dd>
        <dt>요청 사유</dt>
        <dd className="request-item__reason">{detail.reason}</dd>
        <dt>요청 시각</dt>
        <dd>{detail.created_at}</dd>
        <dt>상태</dt>
        <dd>
          <RequestStatusLabel status={detail.status} />
        </dd>
        <dt>처리 결과</dt>
        <dd>{detail.result ? INSPECTION_RESULT_LABELS[detail.result] : NO_VALUE}</dd>
        <dt>처리 사유</dt>
        <dd className="request-item__reason">{detail.result_reason ?? NO_VALUE}</dd>
        <dt>처리자</dt>
        <dd>{detail.processed_by ? memberLabel(detail.processed_by) : NO_VALUE}</dd>
        <dt>처리 시각</dt>
        <dd>{detail.processed_at ?? NO_VALUE}</dd>
      </dl>
    </Card>
  );
}

/** 수거함 기준 정보(현재 raw_bins): 유형·경보 기준 */
function BinInfoCard({ detail, zoneText }: { detail: AdminInspectionRequestDetail; zoneText: string }) {
  const { bin } = detail;
  return (
    <Card title="수거함 기준 정보">
      <dl className="definition-grid">
        <dt>수거함</dt>
        <dd>{binLabel(bin)}</dd>
        <dt>구역</dt>
        <dd>{zoneText}</dd>
        <dt>유형</dt>
        <dd>
          <BinTypeLabel type={bin.bin_type} />
        </dd>
        <dt>경보 기준</dt>
        <dd className="num">{formatPercent(bin.threshold_pct)}</dd>
      </dl>
    </Card>
  );
}

/**
 * 최근 측정 상태(가장 최근에 반영한 기간의 그 수거함 행). 행이 없으면 안내를 보이고, 미확인 수거함의 빈 값은
 * 0이 아니라 '미확인'으로 보인다(마지막 수거 시각은 원래 없을 수 있어 '—').
 */
function LatestCard({ detail }: { detail: AdminInspectionRequestDetail }) {
  const { latest } = detail;
  if (!latest) {
    return (
      <Card title="최근 측정 상태">
        <p className="dashboard-notice">{REQUESTS_MESSAGES.latestEmpty}</p>
      </Card>
    );
  }
  const status = binStatusOf(latest.is_over_threshold);
  const unknown = REQUESTS_MESSAGES.unknownValue;
  return (
    <Card title="최근 측정 상태">
      <dl className="definition-grid sensor-grid">
        <dt>기간</dt>
        <dd>{formatPeriodRange(latest.period_start, latest.period_end)}</dd>
        <dt>초과 여부</dt>
        <dd>
          <StatusBadge tone={BIN_STATUS_TONES[status]} label={BIN_STATUS_LABELS[status]} />
        </dd>
        <dt>적재율</dt>
        <dd className="num">{latest.fill_pct === null ? unknown : formatPercent(latest.fill_pct)}</dd>
        <dt>초과량</dt>
        <dd className="num">{latest.excess_pct === null ? unknown : formatExcessPct(latest.excess_pct)}</dd>
        <dt>측정 시각</dt>
        <dd>{latest.measured_at ?? unknown}</dd>
        <dt>마지막 수거 시각</dt>
        <dd>{latest.last_collected_at ?? NO_VALUE}</dd>
      </dl>
    </Card>
  );
}

/** 처리 이력(오래된 순): 작업·이전 → 다음 상태·결과·사유·작업자·시각 */
function HistoryCard({ history }: { history: readonly AdminInspectionHistoryItem[] }) {
  return (
    <Card title="처리 이력">
      {history.length === 0 ? (
        <p className="dashboard-notice">{REQUESTS_MESSAGES.historyEmpty}</p>
      ) : (
        <div className="table-scroll">
          <table className="data-table request-history-table">
            <caption className="visually-hidden">처리 이력(오래된 순)</caption>
            <thead>
              <tr>
                <th scope="col">시각</th>
                <th scope="col">작업</th>
                <th scope="col">이전 상태</th>
                <th scope="col">다음 상태</th>
                <th scope="col">처리 결과</th>
                <th scope="col">사유</th>
                <th scope="col">작업자</th>
              </tr>
            </thead>
            <tbody>
              {history.map((entry) => (
                <tr key={`${entry.version}-${entry.created_at}-${entry.action}`}>
                  <td className="time">{entry.created_at}</td>
                  <td>{ACTION_LABELS[entry.action]}</td>
                  <td>{entry.from_status ? INSPECTION_STATUS_LABELS[entry.from_status] : NO_VALUE}</td>
                  <td>{INSPECTION_STATUS_LABELS[entry.to_status]}</td>
                  <td>{entry.result ? INSPECTION_RESULT_LABELS[entry.result] : NO_VALUE}</td>
                  <td className="request-item__reason">{entry.reason ?? NO_VALUE}</td>
                  <td>{memberLabel(entry.actor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/**
 * 조치 요청 상세(S9, `/admin/requests/:requestId`). 접근은 조치 요청 관리 메뉴(MenuRoute) 판정을 따른다.
 * 순서: 요청 정보 → 수거함 기준 정보·최근 측정 상태 → 상태 변경 → 처리 이력.
 * 없는 요청(404)이나 형식이 틀린 ID(400 field request_id)는 '요청을 찾을 수 없습니다'와 목록 링크를 보인다.
 */
export function RequestDetailPage() {
  const { requestId = '' } = useParams();
  const titleId = useId();
  const actions = useRequestMenuActions();
  // 상태 변경이 404를 받았는지(조회는 성공했어도 요청이 없어졌다)
  const [goneId, setGoneId] = useState<string | null>(null);

  const detailQuery = useRequestDetailQuery(requestId, QUERY_OPTIONS);
  const zonesQuery = useAdminZonesQuery();
  const detail = detailQuery.currentData;
  const detailError = detailQuery.error ? toApiError(detailQuery.error) : null;
  const zoneItems = zonesQuery.data?.zones;
  const zoneNames = useMemo(() => zoneDisplayNames(zoneItems ?? []), [zoneItems]);
  const notFound =
    goneId === requestId ||
    (detailError !== null &&
      (detailError.status === 404 || (detailError.status === 400 && detailError.field === 'request_id')));
  const refetchDetail = () => void detailQuery.refetch();

  let content: ReactNode;
  if (notFound) {
    content = (
      <div className="dashboard-notice dashboard-notice--block">
        <p className="not-found__message">{REQUESTS_MESSAGES.notFound}</p>
        <p>
          <Link to={ADMIN_REQUESTS_PATH} state={REQUEST_LIST_RETURN_STATE}>
            {REQUESTS_MESSAGES.goToList}
          </Link>
        </p>
      </div>
    );
  } else if (detail) {
    content = (
      <>
        {detailError && <ErrorNotice onRetry={refetchDetail} retrying={detailQuery.isFetching} />}
        <RequestInfoCard detail={detail} zoneText={zoneLabel(zoneNames, detail)} />
        <div className="bin-detail-grid request-bin-grid">
          <BinInfoCard detail={detail} zoneText={zoneLabel(zoneNames, detail.bin)} />
          <LatestCard detail={detail} />
        </div>
        <RequestStatusCard
          key={detail.request_id}
          detail={detail}
          canChange={actions.status}
          onStale={refetchDetail}
          onNotFound={() => setGoneId(requestId)}
        />
        <HistoryCard history={detail.history} />
      </>
    );
  } else if (detailError) {
    content = <ErrorNotice onRetry={refetchDetail} retrying={detailQuery.isFetching} />;
  } else {
    content = <DelayedSpinner label={REQUESTS_MESSAGES.detailLoading} />;
  }

  return (
    <section className="page page--dashboard page--request-detail" aria-labelledby={titleId}>
      <p className="back-link-row">
        <Link to={ADMIN_REQUESTS_PATH} state={REQUEST_LIST_RETURN_STATE} className="back-link">
          <span aria-hidden="true">← </span>
          {REQUESTS_MESSAGES.backToList}
        </Link>
      </p>
      <div className="dashboard-header">
        <h1 id={titleId}>{REQUESTS_MESSAGES.detailTitle}</h1>
      </div>
      {content}
    </section>
  );
}
