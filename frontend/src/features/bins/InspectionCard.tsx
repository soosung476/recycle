import { useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { isTransientError, toApiError } from '../../api/errors';
import type { BinDetailInspection, InspectionRequest, MenuNode } from '../../api/types';
import { stripLikeServer } from '../../lib/strip';
import { FormTextareaField } from '../../components/form/FormTextareaField';
import { ADMIN_REQUESTS_PATH, findMenuByPath, USER_BINS_PATH, type Area } from '../../routes/paths';
import { INSPECTION_RESULT_LABELS, INSPECTION_STATUS_LABELS } from './binLabels';
import { useCreateInspectionRequestMutation } from './binsApi';
import { BINS_MESSAGES } from './binsMessages';
import { checkInspectionReason, codePointLength, REASON_MAX_LENGTH } from './binValidation';

/** '내 점검 요청' 목록(최신순). 상태·처리 결과는 글자와 색으로 함께 보인다. 알림은 보내지 않는다(R7). */
function MyRequests({ requests }: { requests: readonly InspectionRequest[] }) {
  const titleId = useId();
  return (
    <section className="my-requests" aria-labelledby={titleId}>
      <h3 id={titleId}>내 점검 요청</h3>
      {requests.length === 0 ? (
        <p className="my-requests__empty">{BINS_MESSAGES.myRequestsEmpty}</p>
      ) : (
        <ul className="request-list">
          {requests.map((request) => (
            <li key={request.request_id} className="request-item">
              <p className="request-item__head">
                <span className={`request-status request-status--${request.status}`}>
                  {INSPECTION_STATUS_LABELS[request.status]}
                </span>
              </p>
              <dl className="request-item__body">
                <div>
                  <dt>등록 시각</dt>
                  <dd>{request.created_at}</dd>
                </div>
                <div>
                  <dt>요청 사유</dt>
                  <dd className="request-item__reason">{request.reason}</dd>
                </div>
                {request.result && (
                  <div>
                    <dt>처리 결과</dt>
                    <dd>{INSPECTION_RESULT_LABELS[request.result]}</dd>
                  </div>
                )}
                {request.result_reason && (
                  <div>
                    <dt>처리 사유</dt>
                    <dd className="request-item__reason">{request.result_reason}</dd>
                  </div>
                )}
                {request.processed_at && (
                  <div>
                    <dt>처리 시각</dt>
                    <dd>{request.processed_at}</dd>
                  </div>
                )}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface UserInspectionProps {
  binId: string;
  inspection: BinDetailInspection;
  /** 수거함 메뉴 actions에 create가 있는지 */
  canCreate: boolean;
  /** 409(이미 처리 중인 요청이 있음): 상세를 다시 불러온다. */
  onConflict: () => void;
}

/**
 * 사용자 점검 요청(명세 '점검 요청'·R6·R7). 처리 중 요청이 없고 create 권한이 있을 때만 폼을 보인다.
 * 실패하면 작성한 사유를 그대로 둔다(명세 8절).
 */
function UserInspection({ binId, inspection, canCreate, onConflict }: UserInspectionProps) {
  const idPrefix = useId();
  const reasonId = `${idPrefix}-reason`;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState(false);
  const [createRequest, { isLoading: submitting }] = useCreateInspectionRequestMutation();

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setCreated(false);
    setSubmitError(null);
    const checked = checkInspectionReason(reason);
    if (!checked.ok) {
      setFieldError(checked.error);
      textareaRef.current?.focus();
      return;
    }
    setFieldError(null);
    try {
      await createRequest({ bin_id: binId, reason: checked.value }).unwrap();
      setReason('');
      setCreated(true);
    } catch (caught) {
      const error = toApiError(caught);
      if (isTransientError(error)) {
        setSubmitError(BINS_MESSAGES.requestRetry);
      } else if (error.status === 400 && error.field === 'reason') {
        setFieldError(error.message);
        textareaRef.current?.focus();
      } else {
        setSubmitError(error.message);
        if (error.status === 409) onConflict();
      }
    }
  }

  const unsavedReason = submitError && stripLikeServer(reason) !== '' ? reason : null;

  return (
    <>
      {created && (
        <p role="status" className="form-success">
          {BINS_MESSAGES.requestCreated}
        </p>
      )}
      {submitError && (
        <p role="alert" className="form-alert">
          {submitError}
        </p>
      )}
      {inspection.has_open_request ? (
        <>
          <p className="dashboard-notice">{BINS_MESSAGES.openRequestNotice}</p>
          {unsavedReason && (
            <div className="unsaved-reason">
              <p className="unsaved-reason__label">{BINS_MESSAGES.unsavedReason}</p>
              <p className="unsaved-reason__text">{unsavedReason}</p>
            </div>
          )}
        </>
      ) : (
        canCreate && (
          <form className="inspection-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <FormTextareaField
              id={reasonId}
              ref={textareaRef}
              label="요청 사유"
              requirement="required"
              rows={4}
              value={reason}
              hint={`${codePointLength(stripLikeServer(reason))}/${REASON_MAX_LENGTH}`}
              error={fieldError ?? undefined}
              onChange={(event) => setReason(event.target.value)}
            />
            <div className="form-actions">
              <button type="submit" className="button" disabled={submitting}>
                점검 요청
              </button>
            </div>
          </form>
        )
      )}
      <MyRequests requests={inspection.my_requests} />
    </>
  );
}

/** 관리자 상세: 폼·내 요청 목록 없이 처리 중 여부와 조치 요청 관리 연결만 보인다(R-9 ⑦). */
function AdminInspection({ inspection, menus }: { inspection: BinDetailInspection; menus: readonly MenuNode[] }) {
  const requestsMenu = findMenuByPath(menus, ADMIN_REQUESTS_PATH);
  return (
    <>
      <p className="inspection-state">
        {inspection.has_open_request ? BINS_MESSAGES.adminOpenRequest : BINS_MESSAGES.adminNoOpenRequest}
      </p>
      {requestsMenu && (
        <p className="inspection-link">
          <Link to={ADMIN_REQUESTS_PATH}>{requestsMenu.name} 화면으로 이동</Link>
        </p>
      )}
    </>
  );
}

interface InspectionCardProps {
  area: Area;
  binId: string;
  inspection: BinDetailInspection;
  menus: readonly MenuNode[];
  onConflict: () => void;
}

/** '점검 요청' 카드. 센서 최신 상태와 따로 둔다(명세 7.5). */
export function InspectionCard({ area, binId, inspection, menus, onConflict }: InspectionCardProps) {
  const titleId = useId();
  const canCreate = findMenuByPath(menus, USER_BINS_PATH)?.actions.includes('create') ?? false;
  return (
    <section className="dashboard-card inspection-card" aria-labelledby={titleId}>
      <h2 id={titleId}>점검 요청</h2>
      {area === 'admin' ? (
        <AdminInspection inspection={inspection} menus={menus} />
      ) : (
        <UserInspection
          binId={binId}
          inspection={inspection}
          canCreate={canCreate}
          onConflict={onConflict}
        />
      )}
    </section>
  );
}
