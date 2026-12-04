import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type {
  AdminInspectionRequestDetail,
  AdminInspectionStatusChange,
  InspectionResult,
  InspectionTargetStatus,
} from '../../api/types';
import { REQUEST_FAILED_MESSAGE, type FieldErrors } from '../../components/form/formErrors';
import { FormSelectField } from '../../components/form/FormSelectField';
import { FormTextareaField } from '../../components/form/FormTextareaField';
import { stripLikeServer } from '../../lib/strip';
import { INSPECTION_RESULT_LABELS, INSPECTION_STATUS_LABELS } from '../bins/binLabels';
import { codePointLength } from '../bins/binValidation';
import { ConfirmPanel } from '../members/ConfirmPanel';
import {
  ALLOWED_TRANSITIONS,
  checkResultReason,
  conflictCurrentOf,
  memberLabel,
  needsResult,
  RESULT_OPTIONS,
  RESULT_REASON_MAX_LENGTH,
} from './requestRules';
import { useChangeRequestStatusMutation } from './requestsApi';
import { invalidTransitionMessage, irreversibleMessage, REQUESTS_MESSAGES } from './requestsMessages';

/** 입력란에 붙일 수 있는 서버 오류 field(version은 입력란이 없어 카드 위 안내로 보인다) */
const FORM_FIELDS = ['status', 'result', 'result_reason'] as const;
type FormFieldName = (typeof FORM_FIELDS)[number];

function resultOf(value: string): InspectionResult | null {
  return RESULT_OPTIONS.find((result) => result === value) ?? null;
}

interface RequestStatusCardProps {
  detail: AdminInspectionRequestDetail;
  /** 요청자의 admin_requests actions에 status가 있는지 */
  canChange: boolean;
  /** 다른 관리자가 먼저 바꿨거나 허용되지 않는 전환(409): 상세를 다시 받는다. */
  onStale: () => void;
  /** 요청이 없어졌다(404·400 request_id). 화면이 '찾을 수 없음' 안내로 바뀐다. */
  onNotFound: () => void;
}

/**
 * 상태 변경(S9 R-5). 지금 상태에서 허용되는 다음 상태만 고를 수 있다(접수 → 검토 중, 검토 중 → 완료·보류).
 * - 완료·보류는 처리 결과·처리 사유(앞뒤 공백을 뺀 1~500자)가 필수이고 되돌릴 수 없으므로 화면 안 확인 단계 뒤에 보낸다.
 *   검토 중은 결과·사유를 보내지 않는다(null).
 * - 본문 version은 지금 보고 있는 상세의 값이다. 보내는 동안 버튼을 잠근다.
 * - 성공하면 응답 상세로 화면이 바뀌고(캐시 갱신) 완료 안내를 보인다. 실패해도 입력한 사유는 그대로 둔다.
 * - 완료·보류(마지막 상태)는 폼 대신 '처리가 끝난 요청입니다'를, status 실행권이 없으면 권한 안내를 보인다.
 */
export function RequestStatusCard({ detail, canChange, onStale, onNotFound }: RequestStatusCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldIds: Record<FormFieldName, string> = {
    status: `${idPrefix}-status`,
    result: `${idPrefix}-result`,
    result_reason: `${idPrefix}-reason`,
  };
  const [chosen, setChosen] = useState<InspectionTargetStatus | null>(null);
  const [result, setResult] = useState('');
  const [reason, setReason] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<FormFieldName>>({});
  const [alert, setAlert] = useState<ReactNode>(null);
  const [changed, setChanged] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // 오류를 그린 뒤(렌더 뒤) 첫 오류 입력에 초점을 옮긴다. 같은 입력이어도 다시 옮기도록 횟수를 함께 둔다.
  const [focusTarget, setFocusTarget] = useState<{ field: FormFieldName; count: number } | null>(null);
  const [changeStatus] = useChangeRequestStatusMutation();

  const focusId = focusTarget ? fieldIds[focusTarget.field] : null;
  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus();
  }, [focusId, focusTarget]);

  const allowed = ALLOWED_TRANSITIONS[detail.status];
  // 상세를 다시 받아 상태가 바뀌면 고른 상태가 더는 선택지에 없을 수 있다. 그때는 첫 선택지다.
  const selected = chosen && allowed.includes(chosen) ? chosen : (allowed[0] ?? null);
  const withResult = selected !== null && needsResult(selected);

  function showFieldErrors(errors: FieldErrors<FormFieldName>) {
    setFieldErrors(errors);
    const first = FORM_FIELDS.find((field) => errors[field] !== undefined);
    if (first) setFocusTarget((previous) => ({ field: first, count: (previous?.count ?? 0) + 1 }));
  }

  /** 클라이언트 검사. 통과하면 보낼 본문, 아니면 null(입력란 오류를 보인다) */
  function buildBody(): AdminInspectionStatusChange | null {
    if (!selected) return null;
    if (!withResult) {
      return { status: selected, result: null, result_reason: null, version: detail.version };
    }
    const errors: FieldErrors<FormFieldName> = {};
    const chosenResult = resultOf(result);
    if (!chosenResult) errors.result = REQUESTS_MESSAGES.resultRequired;
    const checked = checkResultReason(reason);
    if (!checked.ok) errors.result_reason = checked.error;
    if (!chosenResult || !checked.ok) {
      showFieldErrors(errors);
      return null;
    }
    return { status: selected, result: chosenResult, result_reason: checked.value, version: detail.version };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setChanged(false);
    setAlert(null);
    const body = buildBody();
    if (!body) return;
    setFieldErrors({});
    // 완료·보류는 되돌릴 수 없으므로 화면 안 확인 단계를 먼저 연다(브라우저 대화상자를 쓰지 않는다).
    if (needsResult(body.status)) {
      setConfirming(true);
      return;
    }
    void send(body);
  }

  function confirmSend() {
    const body = buildBody();
    if (!body) {
      setConfirming(false);
      return;
    }
    void send(body);
  }

  function cancelConfirm() {
    setConfirming(false);
    document.getElementById(`${idPrefix}-submit`)?.focus();
  }

  /** 보낸 상태의 폼에 그 입력란이 있는지(검토 중은 처리 결과·사유 입력란이 없다) */
  function hasInput(field: FormFieldName, status: InspectionTargetStatus): boolean {
    return field === 'status' || needsResult(status);
  }

  function fail(raw: unknown, sentStatus: InspectionTargetStatus) {
    const error = toApiError(raw);
    if (isTransientError(error)) {
      setAlert(REQUEST_FAILED_MESSAGE);
      return;
    }
    if (error.status === 404 || (error.status === 400 && error.field === 'request_id')) {
      onNotFound();
      return;
    }
    if (error.status === 400) {
      // 지금 폼에 없는 입력란의 오류(예: 검토 중인데 result_reason)는 폼 위 안내로 보인다.
      const field = FORM_FIELDS.find((name) => name === error.field && hasInput(name, sentStatus));
      if (field) showFieldErrors({ [field]: error.message });
      else setAlert(error.message);
      return;
    }
    if (error.status === 403) {
      // 권한·메뉴는 baseQuery가 다시 받는다(G7). status가 회수됐으면 폼 대신 권한 안내로 바뀐다.
      setAlert(REQUESTS_MESSAGES.forbidden);
      return;
    }
    if (error.status === 409 && error.code === 'INSPECTION_VERSION_CONFLICT') {
      const current = conflictCurrentOf(error.current);
      setAlert(
        <>
          {REQUESTS_MESSAGES.versionConflict}
          {current && (
            <>
              {' '}
              <span className="conflict-current">
                현재 상태: {INSPECTION_STATUS_LABELS[current.status]} · 처리자:{' '}
                {current.processed_by ? memberLabel(current.processed_by) : '없음'}
              </span>
            </>
          )}
        </>,
      );
      onStale();
      return;
    }
    if (error.status === 409 && error.code === 'INSPECTION_INVALID_TRANSITION') {
      const current = conflictCurrentOf(error.current);
      setAlert(invalidTransitionMessage(INSPECTION_STATUS_LABELS[current?.status ?? detail.status]));
      onStale();
      return;
    }
    if (error.status === 409 && error.code === 'CONCURRENT_UPDATE') {
      setAlert(REQUESTS_MESSAGES.concurrentUpdate);
      return;
    }
    setAlert(error.message);
  }

  async function send(body: AdminInspectionStatusChange) {
    if (busy) return;
    setBusy(true);
    const response = await changeStatus({ requestId: detail.request_id, body });
    setBusy(false);
    setConfirming(false);
    if (response.error) {
      fail(response.error, body.status);
      return;
    }
    setChosen(null);
    setResult('');
    setReason('');
    setFieldErrors({});
    setChanged(true);
  }

  function choose(value: string) {
    const next = allowed.find((status) => status === value) ?? null;
    setChosen(next);
    setConfirming(false);
    setFieldErrors({});
  }

  const finished = allowed.length === 0;
  const unsavedReason = alert !== null && finished && stripLikeServer(reason) !== '' ? reason : null;

  let body: ReactNode;
  if (!canChange) {
    body = <p className="dashboard-notice">{REQUESTS_MESSAGES.noStatusPermission}</p>;
  } else if (finished || !selected) {
    body = (
      <>
        <p className="dashboard-notice">{REQUESTS_MESSAGES.finished}</p>
        {unsavedReason && (
          <div className="unsaved-reason">
            <p className="unsaved-reason__label">{REQUESTS_MESSAGES.unsavedReason}</p>
            <p className="unsaved-reason__text">{unsavedReason}</p>
          </div>
        )}
      </>
    );
  } else {
    const statusLabel = INSPECTION_STATUS_LABELS[selected];
    body = (
      <form className="request-status-form" onSubmit={handleSubmit} noValidate>
        <FormSelectField
          id={fieldIds.status}
          label="바꿀 상태"
          value={selected}
          error={fieldErrors.status}
          disabled={busy}
          onChange={(event) => choose(event.target.value)}
        >
          {allowed.map((status) => (
            <option key={status} value={status}>
              {INSPECTION_STATUS_LABELS[status]}
            </option>
          ))}
        </FormSelectField>
        {withResult && (
          <>
            <FormSelectField
              id={fieldIds.result}
              label="처리 결과"
              value={result}
              error={fieldErrors.result}
              hint="상태와 따로 고릅니다."
              onChange={(event) => setResult(event.target.value)}
            >
              <option value="">선택하세요</option>
              {RESULT_OPTIONS.map((item) => (
                <option key={item} value={item}>
                  {INSPECTION_RESULT_LABELS[item]}
                </option>
              ))}
            </FormSelectField>
            <FormTextareaField
              id={fieldIds.result_reason}
              label="처리 사유"
              requirement="required"
              rows={4}
              value={reason}
              hint={`${codePointLength(stripLikeServer(reason))}/${RESULT_REASON_MAX_LENGTH}`}
              error={fieldErrors.result_reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </>
        )}
        <div className="form-actions">
          <button id={`${idPrefix}-submit`} type="submit" className="button" disabled={busy || confirming}>
            상태 변경
          </button>
        </div>
        {confirming && (
          <ConfirmPanel
            title="상태 변경 확인"
            confirmLabel={`${statusLabel}로 변경`}
            busy={busy}
            danger
            onConfirm={confirmSend}
            onCancel={cancelConfirm}
          >
            <p>{irreversibleMessage(statusLabel)}</p>
          </ConfirmPanel>
        )}
      </form>
    );
  }

  return (
    <section className="dashboard-card request-status-card" aria-labelledby={titleId}>
      <h2 id={titleId}>상태 변경</h2>
      {changed && (
        <p role="status" className="form-success">
          {REQUESTS_MESSAGES.changed}
        </p>
      )}
      {alert !== null && (
        <p role="alert" className="form-alert">
          {alert}
        </p>
      )}
      {body}
    </section>
  );
}
