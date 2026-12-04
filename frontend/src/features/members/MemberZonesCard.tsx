import { useId, useMemo, useState, type FormEvent } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { zoneDisplayNames, zoneLabel } from '../dashboard/format';
import { useAdminZonesQuery, useAssignMemberZonesMutation, useMemberZonesQuery } from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';

/** 다시 열면(마운트) 같은 값으로 다시 부른다. */
const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

interface MemberZonesCardProps {
  memberId: string;
  /** 요청자가 담당 구역을 바꿀 수 있는지(update 실행권 ∧ manageable) */
  canEdit: boolean;
  /** 권한·대상이 바뀌었을 수 있을 때 상세를 다시 불러온다. */
  onStale: () => void;
}

/**
 * 담당 구역(R-10). 사용자 역할 회원에게만 보인다. 바꿀 수 있으면 구역 15개를 체크박스로 보이고
 * '담당 구역 저장'으로 전체를 교체한다(zone_id 순, 빈 배열이면 모두 해제). 바꿀 수 없으면 목록만 보인다.
 * 표시 이름은 수거함 화면(S4)과 같다(이름이 겹치면 '이름 · ID').
 * 고른 값은 저장 전까지 이 카드에만 두고, 담당 구역이 백그라운드에서 다시 불려도 덮어쓰지 않는다.
 */
export function MemberZonesCard({ memberId, canEdit, onStale }: MemberZonesCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const zonesQuery = useAdminZonesQuery(undefined, QUERY_OPTIONS);
  const assignedQuery = useMemberZonesQuery(memberId, QUERY_OPTIONS);
  const [assignZones, { isLoading: saving }] = useAssignMemberZonesMutation();
  const [edited, setEdited] = useState<ReadonlySet<string> | null>(null);
  const [saved, setSaved] = useState(false);
  const [alert, setAlert] = useState<string | null>(null);

  const allZones = zonesQuery.data?.zones;
  const assigned = assignedQuery.currentData?.zones;
  const names = useMemo(() => zoneDisplayNames(allZones ?? assigned ?? []), [allZones, assigned]);
  const assignedIds = useMemo(() => new Set((assigned ?? []).map((zone) => zone.zone_id)), [assigned]);
  const selected = edited ?? assignedIds;

  function toggle(zoneId: string, checked: boolean) {
    const next = new Set(selected);
    if (checked) next.add(zoneId);
    else next.delete(zoneId);
    setEdited(next);
    setSaved(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaved(false);
    setAlert(null);
    const zoneIds = [...selected].sort();
    const result = await assignZones({ memberId, body: { zone_ids: zoneIds } });
    if (!result.error) {
      setEdited(null);
      setSaved(true);
      return;
    }
    const error = toApiError(result.error);
    setAlert(isTransientError(error) ? REQUEST_FAILED_MESSAGE : error.message);
    // 권한·대상이 바뀌었거나(403·404) 대상이 관리자 역할로 바뀌었으면(ZONE_ASSIGNMENT_NOT_ALLOWED) 상세를 다시 불러온다.
    if (error.status === 403 || error.status === 404 || error.code === 'ZONE_ASSIGNMENT_NOT_ALLOWED') onStale();
  }

  let content;
  const loadError = assignedQuery.isError || (canEdit && zonesQuery.isError);
  if (!assigned || (canEdit && !allZones)) {
    content = loadError ? (
      <ErrorNotice
        onRetry={() => {
          void assignedQuery.refetch();
          void zonesQuery.refetch();
        }}
        retrying={assignedQuery.isFetching || zonesQuery.isFetching}
      />
    ) : (
      <DelayedSpinner label="담당 구역을 불러오는 중입니다" />
    );
  } else if (canEdit && allZones) {
    content = (
      <form className="zones-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <fieldset className="zones-fieldset">
          <legend>담당 구역 선택</legend>
          <div className="zones-options">
            {allZones.map((zone) => (
              <label key={zone.zone_id} className="zones-option">
                <input
                  type="checkbox"
                  name="zone_ids"
                  value={zone.zone_id}
                  checked={selected.has(zone.zone_id)}
                  onChange={(event) => toggle(zone.zone_id, event.target.checked)}
                />
                {zoneLabel(names, zone)}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="zones-form__count">{selected.size}개 구역을 골랐습니다.</p>
        <div className="form-actions">
          <button type="submit" className="button" disabled={saving}>
            담당 구역 저장
          </button>
        </div>
      </form>
    );
  } else if (assigned.length === 0) {
    content = <p className="dashboard-notice">{MEMBERS_MESSAGES.zonesEmpty}</p>;
  } else {
    content = (
      <ul className="zones-list">
        {assigned.map((zone) => (
          <li key={zone.zone_id}>{zoneLabel(names, zone)}</li>
        ))}
      </ul>
    );
  }

  return (
    <section className="card" aria-labelledby={titleId}>
      <h2 id={titleId}>담당 구역</h2>
      {saved && (
        <p role="status" className="form-success">
          {MEMBERS_MESSAGES.zonesSaved}
        </p>
      )}
      {alert && (
        <p role="alert" className="form-alert">
          {alert}
        </p>
      )}
      {content}
    </section>
  );
}
