import { useEffect, useId, useState, type FormEvent } from 'react';
import { isTransientError } from '../../api/errors';
import type { ApiError, InspectionRequestStatus } from '../../api/types';
import { FormAlert } from '../../components/form/FormAlert';
import {
  clientFormErrors,
  emptyFormErrors,
  serverFormErrors,
  type FieldErrors,
  type FormErrorState,
} from '../../components/form/formErrors';
import { FormField } from '../../components/form/FormField';
import { FormSelectField } from '../../components/form/FormSelectField';
import { INSPECTION_STATUS_LABELS } from '../bins/binLabels';
import { checkKeyword, KEYWORD_MAX_LENGTH } from '../bins/binValidation';
import { REQUEST_STATUS_OPTIONS } from './requestRules';
import type { RequestListConditions } from './requestsSlice';

/** 이 카드의 입력란에 붙일 수 있는 서버 오류 field. page·size는 입력란이 없어 카드 위 안내로 보인다. */
const QUERY_FIELDS = ['status', 'keyword'] as const;
type QueryField = (typeof QUERY_FIELDS)[number];

export interface RequestListQuery {
  status: InspectionRequestStatus | null;
  keyword: string;
}

interface RequestListConditionsCardProps {
  conditions: RequestListConditions;
  /** 적용된 조건으로 list를 부른 결과 오류(400). field가 이 카드의 입력란이면 그 입력란에, 아니면 카드 위에 보인다. */
  serverError: ApiError | null;
  onApply: (query: RequestListQuery) => void;
}

function statusOf(value: string): InspectionRequestStatus | null {
  return REQUEST_STATUS_OPTIONS.find((status) => status === value) ?? null;
}

/**
 * 조치 요청 목록 조회 조건(S9 R-3): 상태(전체·접수·검토 중·완료·보류)·검색어(수거함 ID·이름 일부). '조회'를 눌러야 적용한다.
 * 50자를 넘는 검색어는 입력란 오류로 보이고 API를 부르지 않는다(초점은 렌더 뒤에 옮긴다).
 */
export function RequestListConditionsCard({ conditions, serverError, onApply }: RequestListConditionsCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const keywordId = `${idPrefix}-keyword`;
  const [status, setStatus] = useState<string>(conditions.status ?? '');
  const [keyword, setKeyword] = useState(conditions.keyword);
  const [clientErrors, setClientErrors] = useState<FieldErrors<QueryField> | null>(null);
  // 오류를 그린 뒤 첫 오류 입력에 초점을 옮긴다(같은 오류를 다시 내도 옮기도록 횟수로 센다).
  const [focusRequest, setFocusRequest] = useState(0);

  useEffect(() => {
    if (focusRequest > 0) document.getElementById(keywordId)?.focus();
  }, [focusRequest, keywordId]);

  let errors: FormErrorState<QueryField> = emptyFormErrors();
  if (clientErrors) errors = clientFormErrors(clientErrors);
  else if (serverError && !isTransientError(serverError)) {
    errors = serverFormErrors(serverError, QUERY_FIELDS);
  }
  const { fields } = errors;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const check = checkKeyword(keyword);
    if (!check.ok) {
      setClientErrors({ keyword: check.error });
      setFocusRequest((count) => count + 1);
      return;
    }
    setClientErrors(null);
    setKeyword(check.value);
    onApply({ status: statusOf(status), keyword: check.value });
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>조회 조건</h2>
      <FormAlert errors={errors} />
      <form className="query-form" onSubmit={handleSubmit} noValidate>
        <FormSelectField
          id={`${idPrefix}-status`}
          label="상태"
          value={status}
          error={fields.status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">전체</option>
          {REQUEST_STATUS_OPTIONS.map((item) => (
            <option key={item} value={item}>
              {INSPECTION_STATUS_LABELS[item]}
            </option>
          ))}
        </FormSelectField>
        <FormField
          id={keywordId}
          label="검색어"
          type="search"
          value={keyword}
          hint={`수거함 ID·이름 일부, ${KEYWORD_MAX_LENGTH}자 이하`}
          error={fields.keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
        <div className="query-form__actions">
          <button type="submit" className="button">
            조회
          </button>
        </div>
      </form>
    </section>
  );
}
