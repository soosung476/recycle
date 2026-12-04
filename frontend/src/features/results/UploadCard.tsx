import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { toApiError } from '../../api/errors';
import type { ResultApplyResponse, ResultBatchView, ResultType } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormField } from '../../components/form/FormField';
import { FormSelectField } from '../../components/form/FormSelectField';
import type { FieldErrors } from '../../components/form/formErrors';
import { StatusBadge } from '../../components/StatusBadge';
import { stripLikeServer } from '../../lib/strip';
import { characterLength } from '../account/validation';
import { BatchDetail } from './BatchDetail';
import type { ResultMenuActions } from './resultAccess';
import { RESULT_TYPE_LABELS, RESULT_TYPES, RESULTS_MESSAGES } from './resultLabels';
import { resultsApi, useResultBatchesQuery, useResultBatchQuery } from './resultsApi';
import { uploadErrorView, type UploadField } from './uploadErrors';

const PIN_NAME_MAX = 100;

type Notice = { tone: 'success' | 'info'; text: string };

function isResultType(value: string): value is ResultType {
  return (RESULT_TYPES as readonly string[]).includes(value);
}

/** 반영 결과 안내(R-6) */
function applyNotice(response: ResultApplyResponse): string {
  if (response.outcome === 'already_applied') return RESULTS_MESSAGES.alreadyApplied;
  if (response.outcome === 'superseded') return RESULTS_MESSAGES.superseded;
  const reused = response.files.filter((file) => file.reused).map((file) => RESULT_TYPE_LABELS[file.result_type]);
  return reused.length > 0
    ? `${RESULTS_MESSAGES.applied} 같은 내용이라 집계 행을 재사용: ${reused.join('·')}.`
    : RESULTS_MESSAGES.applied;
}

interface UploadFormProps {
  /** 선택한 대기 묶음(있으면 '이 묶음에 올리기'를 보인다) */
  selected: ResultBatchView | null;
  onUploaded: (batch: ResultBatchView) => void;
  onBatchGone: () => void;
}

/**
 * 결과 올리기(R-4): 결과 종류·출력 Pin·파일(.xlsx·.csv). 기간은 서버가 파일에서 읽으므로 입력하지 않는다.
 * 파일 크기는 미리 검사하지 않는다(서버 FILE_TOO_LARGE 문구를 보인다). 올리는 중에는 두 버튼을 잠근다.
 */
function UploadForm({ selected, onUploaded, onBatchGone }: UploadFormProps) {
  const dispatch = useAppDispatch();
  const idPrefix = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [resultType, setResultType] = useState<ResultType>('bin_latest');
  const [pinName, setPinName] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // 업로드에 성공하면 파일 입력란을 새로 만들어 고른 파일을 비운다.
  const [fileInputKey, setFileInputKey] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<UploadField>>({});
  const [general, setGeneral] = useState<string | null>(null);
  const target = selected?.status === 'pending' ? selected : null;
  const replacing = target !== null && target.files[resultType] !== null;

  function focusFirstInvalid() {
    // 오류 문구가 그려진 뒤 첫 오류 입력란에 초점을 둔다.
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  }

  async function upload(batchId: string | null) {
    const pin = stripLikeServer(pinName);
    const errors: FieldErrors<UploadField> = {};
    if (pin === '') errors.pin_name = RESULTS_MESSAGES.pinRequired;
    else if (characterLength(pin) > PIN_NAME_MAX) errors.pin_name = RESULTS_MESSAGES.pinTooLong;
    if (!file) errors.file = RESULTS_MESSAGES.fileRequired;
    setGeneral(null);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || !file) {
      focusFirstInvalid();
      return;
    }

    setUploading(true);
    try {
      // 파일이 스토어에 남지 않도록 추적하지 않는 요청으로 보낸다.
      const batch = await dispatch(
        resultsApi.endpoints.uploadResult.initiate(
          { file, result_type: resultType, pin_name: pin, batch_id: batchId },
          { track: false },
        ),
      ).unwrap();
      setFile(null);
      setFileInputKey((key) => key + 1);
      onUploaded(batch);
    } catch (error) {
      const view = uploadErrorView(toApiError(error));
      setFieldErrors(view.fields);
      setGeneral(view.general);
      if (view.batchGone) onBatchGone();
      focusFirstInvalid();
    } finally {
      setUploading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!uploading) void upload(null);
  }

  return (
    <form ref={formRef} className="page-form result-upload" onSubmit={handleSubmit} noValidate aria-busy={uploading}>
      {general && (
        <p role="alert" className="form-alert">
          {general}
        </p>
      )}
      <FormSelectField
        id={`${idPrefix}-type`}
        label="결과 종류"
        value={resultType}
        error={fieldErrors.result_type}
        disabled={uploading}
        onChange={(event) => {
          if (isResultType(event.target.value)) setResultType(event.target.value);
        }}
      >
        {RESULT_TYPES.map((type) => (
          <option key={type} value={type}>
            {RESULT_TYPE_LABELS[type]} ({type})
          </option>
        ))}
      </FormSelectField>
      <FormField
        id={`${idPrefix}-pin`}
        label="출력 Pin"
        requirement="required"
        value={pinName}
        hint="SYNCBOX에서 이 결과를 내보낸 출력 Pin 이름(1~100자)"
        error={fieldErrors.pin_name}
        disabled={uploading}
        autoComplete="off"
        onChange={(event) => setPinName(event.target.value)}
      />
      <FormField
        key={fileInputKey}
        id={`${idPrefix}-file`}
        label="결과 파일"
        requirement="required"
        type="file"
        accept=".xlsx,.csv"
        hint="SYNCBOX 결과 .xlsx(result 시트) 또는 UTF-8 .csv. 기준 기간은 파일에서 읽습니다."
        error={fieldErrors.file}
        disabled={uploading}
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
      />
      {target && (
        <p className="form-field__hint">
          선택한 묶음: {target.period_start} ~ {target.period_end}
          {replacing && ` · 이 묶음에 이미 ${RESULT_TYPE_LABELS[resultType]} 파일이 있어 '이 묶음에 올리기'를 하면 교체됩니다.`}
        </p>
      )}
      <div className="form-actions">
        <button type="submit" className="button" disabled={uploading}>
          새 묶음으로 올리기
        </button>
        {target && (
          <button
            type="button"
            className="button button--secondary"
            disabled={uploading}
            onClick={() => void upload(target.batch_id)}
          >
            이 묶음에 올리기
          </button>
        )}
      </div>
      {uploading && (
        <p role="status" className="form-notice">
          {RESULTS_MESSAGES.uploading}
        </p>
      )}
    </form>
  );
}

/** 대기 묶음의 준비 여부(색+텍스트). 오류 칸과 빈 칸이 함께 있으면 둘 다 적고, 오류가 있으면 경고 색이다. */
function readiness(batch: ResultBatchView) {
  if (batch.ready) return <StatusBadge tone="normal" label="반영 준비됨" />;
  const labels = (types: readonly ResultType[]) => types.map((type) => RESULT_TYPE_LABELS[type]).join('·');
  const invalid = RESULT_TYPES.filter((type) => batch.files[type]?.valid === false);
  const parts = [
    ...(invalid.length > 0 ? [`오류 있음: ${labels(invalid)}`] : []),
    ...(batch.missing.length > 0 ? [`없음: ${labels(batch.missing)}`] : []),
  ];
  return <StatusBadge tone={invalid.length > 0 ? 'warning' : 'unknown'} label={parts.join(' · ')} />;
}

interface BatchListProps {
  selectedId: string | null;
  onSelect: (batchId: string) => void;
}

/** 내 대기 묶음(생성 최신순): 기간·만료 시각·준비 여부. 하나를 고르면 묶음 보기를 보인다. */
function BatchList({ selectedId, onSelect }: BatchListProps) {
  const titleId = useId();
  const query = useResultBatchesQuery();
  const data = query.currentData ?? (query.isFetching ? query.data : undefined);

  let body;
  if (data) {
    body =
      data.batches.length === 0 ? (
        <p className="dashboard-notice">{RESULTS_MESSAGES.batchesEmpty}</p>
      ) : (
        <ul className="result-batch-list">
          {data.batches.map((batch) => (
            <li key={batch.batch_id}>
              <button
                type="button"
                className="result-batch-list__item"
                aria-pressed={batch.batch_id === selectedId}
                onClick={() => onSelect(batch.batch_id)}
              >
                <span className="time">
                  {batch.period_start} ~ {batch.period_end}
                </span>
                <span className="result-batch-list__expires">만료 {batch.expires_at}</span>
                {readiness(batch)}
              </button>
            </li>
          ))}
        </ul>
      );
  } else if (query.isError) {
    body = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    body = <DelayedSpinner label={RESULTS_MESSAGES.batchesLoading} />;
  }

  return (
    <section className="result-batches" aria-labelledby={titleId} aria-busy={query.isFetching}>
      <h3 id={titleId}>{RESULTS_MESSAGES.batchesTitle}</h3>
      {body}
    </section>
  );
}

/** 선택한 묶음을 받아 보인다. 만료되었거나 없으면(404) 안내한다. */
function SelectedBatch({
  batchId,
  access,
  onApplied,
  onCancelled,
  onGone,
}: {
  batchId: string;
  access: ResultMenuActions;
  onApplied: (response: ResultApplyResponse) => void;
  onCancelled: () => void;
  onGone: () => void;
}) {
  const query = useResultBatchQuery(batchId);
  const batch = query.currentData ?? (query.isFetching ? query.data : undefined);
  const gone = query.isError && toApiError(query.error).status === 404;
  // 만료·취소·반영된 묶음(404): 선택을 풀고 대기 목록을 실제로 다시 받으며 안내한다(상위 onGone).
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  if (batch && batch.batch_id === batchId) {
    return <BatchDetail batch={batch} access={access} onApplied={onApplied} onCancelled={onCancelled} onGone={onGone} />;
  }
  if (gone) return null;
  if (query.isError) {
    return <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  }
  return <DelayedSpinner label={RESULTS_MESSAGES.batchLoading} />;
}

/**
 * 결과 올리기·반영 영역(R-4~R-6). apply 실행권이 없으면 올리기·취소·반영 컨트롤 대신 권한 안내를 보인다.
 */
export function UploadCard({ access }: { access: ResultMenuActions }) {
  const titleId = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const selectedQuery = useResultBatchQuery(selectedId ?? '', { skip: selectedId === null });
  const selected = selectedId !== null && selectedQuery.currentData?.batch_id === selectedId ? selectedQuery.currentData : null;
  const batchesQuery = useResultBatchesQuery();

  function batchGone() {
    setSelectedId(null);
    setNotice({ tone: 'info', text: RESULTS_MESSAGES.batchNotFound });
    void batchesQuery.refetch();
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>{RESULTS_MESSAGES.uploadTitle}</h2>
      {notice && (
        <p role="status" className={notice.tone === 'success' ? 'form-success' : 'form-notice'}>
          {notice.text}
        </p>
      )}
      {access.apply ? (
        <UploadForm
          selected={selected}
          onUploaded={(batch) => {
            setNotice(null);
            setSelectedId(batch.batch_id);
          }}
          onBatchGone={batchGone}
        />
      ) : (
        <p className="dashboard-notice">{RESULTS_MESSAGES.noApplyPermission}</p>
      )}
      <BatchList
        selectedId={selectedId}
        onSelect={(batchId) => {
          setNotice(null);
          setSelectedId(batchId);
        }}
      />
      {selectedId !== null && (
        <SelectedBatch
          key={selectedId}
          batchId={selectedId}
          access={access}
          onApplied={(response) => {
            setSelectedId(null);
            setNotice({ tone: 'success', text: applyNotice(response) });
          }}
          onCancelled={() => {
            setSelectedId(null);
            setNotice({ tone: 'success', text: RESULTS_MESSAGES.cancelled });
          }}
          onGone={batchGone}
        />
      )}
    </section>
  );
}

