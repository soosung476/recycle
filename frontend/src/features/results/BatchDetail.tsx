import { useEffect, useId, useRef, useState } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type { ResultApplyResponse, ResultBatchView } from '../../api/types';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { StatusBadge } from '../../components/StatusBadge';
import { ConfirmPanel } from '../members/ConfirmPanel';
import type { ResultMenuActions } from './resultAccess';
import { BATCH_STATE_LABELS, notReadyReason, RESULT_TYPES, RESULTS_MESSAGES } from './resultLabels';
import { useApplyResultBatchMutation, useCancelResultBatchMutation } from './resultsApi';
import { UploadSlot } from './UploadSlot';

type Step = 'idle' | 'confirm-apply' | 'confirm-cancel';

interface BatchDetailProps {
  batch: ResultBatchView;
  access: ResultMenuActions;
  onApplied: (response: ResultApplyResponse) => void;
  onCancelled: () => void;
  /** 묶음이 만료되었거나 없음(404) */
  onGone: () => void;
}

/**
 * 선택한 묶음 보기(R-5)와 반영·취소(R-6).
 * - '반영'은 묶음이 ready이고 apply 실행권이 있을 때만 누를 수 있다(아니면 비활성 + 이유).
 * - 반영·취소는 화면 안 확인 단계(ConfirmPanel) 뒤에 보낸다. 브라우저 대화상자를 쓰지 않는다.
 * - 반영 400 BATCH_NOT_READY는 서버 문구(묶음은 resultsApi가 다시 받는다), 409 CONCURRENT_UPDATE는 다시 시도 안내다.
 */
export function BatchDetail({ batch, access, onApplied, onCancelled, onGone }: BatchDetailProps) {
  const titleId = useId();
  const reasonId = useId();
  const [step, setStep] = useState<Step>('idle');
  const [failure, setFailure] = useState<string | null>(null);
  const [applyBatch, applyState] = useApplyResultBatchMutation();
  const [cancelBatch, cancelState] = useCancelResultBatchMutation();
  const applyButtonRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  // 확인 단계를 취소하면 그 단계를 연 버튼으로 초점을 돌린다(버튼은 확인 단계가 닫힌 뒤 다시 그려진다).
  const returnFocusRef = useRef<'apply' | 'cancel' | null>(null);

  useEffect(() => {
    if (step !== 'idle' || !returnFocusRef.current) return;
    (returnFocusRef.current === 'apply' ? applyButtonRef : cancelButtonRef).current?.focus();
    returnFocusRef.current = null;
  }, [step]);
  const busy = applyState.isLoading || cancelState.isLoading;
  const state = BATCH_STATE_LABELS[batch.status] ?? { tone: 'unknown' as const, label: batch.status };
  const range = `${batch.period_start}~${batch.period_end}`;
  const pending = batch.status === 'pending';
  const invalid = RESULT_TYPES.filter((type) => batch.files[type] !== null && batch.files[type]?.valid === false);
  const reason = batch.ready ? null : notReadyReason(batch.missing, invalid);

  function failWith(error: unknown, kind: 'apply' | 'cancel') {
    const apiError = toApiError(error);
    if (apiError.status === 404 && apiError.code === 'BATCH_NOT_FOUND') {
      onGone();
      return;
    }
    if (isTransientError(apiError)) setFailure(REQUEST_FAILED_MESSAGE);
    else if (kind === 'apply' && apiError.status === 409) setFailure(RESULTS_MESSAGES.concurrentUpdate);
    else setFailure(apiError.message);
  }

  async function confirmApply() {
    setFailure(null);
    try {
      const response = await applyBatch(batch.batch_id).unwrap();
      setStep('idle');
      onApplied(response);
    } catch (error) {
      setStep('idle');
      failWith(error, 'apply');
    }
  }

  async function confirmCancel() {
    setFailure(null);
    try {
      await cancelBatch(batch.batch_id).unwrap();
      setStep('idle');
      onCancelled();
    } catch (error) {
      setStep('idle');
      failWith(error, 'cancel');
    }
  }

  return (
    <section className="result-batch" aria-labelledby={titleId}>
      <h3 id={titleId}>선택한 묶음</h3>
      <dl className="definition-grid">
        <dt>기준 기간</dt>
        <dd className="time">
          {batch.period_start} ~ {batch.period_end}
        </dd>
        <dt>생성 시각</dt>
        <dd className="time">{batch.created_at}</dd>
        <dt>만료 시각</dt>
        <dd className="time">{batch.expires_at}</dd>
        <dt>상태</dt>
        <dd>
          <StatusBadge tone={state.tone} label={state.label} />
        </dd>
      </dl>
      <div className="result-slots">
        {RESULT_TYPES.map((type) => (
          <UploadSlot key={type} resultType={type} upload={batch.files[type]} canDownload={access.download} />
        ))}
      </div>
      {access.apply && pending && (
        <div className="result-batch__actions">
          {failure && (
            <p role="alert" className="form-alert">
              {failure}
            </p>
          )}
          {step === 'confirm-apply' && (
            <ConfirmPanel
              title="반영 확인"
              confirmLabel="반영하기"
              busy={busy}
              onConfirm={() => void confirmApply()}
              onCancel={() => {
                returnFocusRef.current = 'apply';
                setStep('idle');
              }}
            >
              <p>이 기간({range})의 현재 결과를 바꿉니다.</p>
            </ConfirmPanel>
          )}
          {step === 'confirm-cancel' && (
            <ConfirmPanel
              title="묶음 취소 확인"
              confirmLabel="묶음 취소하기"
              danger
              busy={busy}
              onConfirm={() => void confirmCancel()}
              onCancel={() => {
                returnFocusRef.current = 'cancel';
                setStep('idle');
              }}
            >
              <p>이 묶음({range})에 올린 파일을 지우고 취소합니다. 되돌릴 수 없습니다.</p>
            </ConfirmPanel>
          )}
          {step === 'idle' && (
            <div className="form-actions">
              <button
                ref={applyButtonRef}
                type="button"
                className="button"
                disabled={!batch.ready || busy}
                aria-describedby={reason ? reasonId : undefined}
                onClick={() => {
                  setFailure(null);
                  setStep('confirm-apply');
                }}
              >
                반영
              </button>
              <button
                ref={cancelButtonRef}
                type="button"
                className="button button--secondary"
                disabled={busy}
                onClick={() => {
                  setFailure(null);
                  setStep('confirm-cancel');
                }}
              >
                묶음 취소
              </button>
            </div>
          )}
          {reason && step === 'idle' && (
            <p id={reasonId} className="form-field__hint">
              {reason}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
