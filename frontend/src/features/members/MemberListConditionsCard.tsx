import { useId, useState, type FormEvent } from 'react';
import { isTransientError } from '../../api/errors';
import type { AccountStatus, ApiError, Role } from '../../api/types';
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
import { ACCOUNT_STATUS_LABELS, ROLE_LABELS } from '../account/accountLabels';
import { checkMemberKeyword, MEMBER_KEYWORD_MAX_LENGTH, ROLE_ORDER } from './memberRules';
import type { MemberListConditions } from './membersSlice';

/** 이 카드의 입력란에 붙일 수 있는 서버 오류 field */
const QUERY_FIELDS = ['keyword', 'role', 'status'] as const;
type QueryField = (typeof QUERY_FIELDS)[number];

const STATUS_OPTIONS: readonly AccountStatus[] = ['active', 'inactive'];

export interface MemberListQuery {
  keyword: string;
  role: Role | null;
  status: AccountStatus | null;
}

interface MemberListConditionsCardProps {
  conditions: MemberListConditions;
  /** 적용된 조건으로 search를 부른 결과 오류(400). field가 이 카드의 입력란이면 그 입력란에 붙인다. */
  serverError: ApiError | null;
  onApply: (query: MemberListQuery) => void;
}

function roleOf(value: string): Role | null {
  return ROLE_ORDER.find((role) => role === value) ?? null;
}

function statusOf(value: string): AccountStatus | null {
  return STATUS_OPTIONS.find((status) => status === value) ?? null;
}

/**
 * 회원 목록 조회 조건(R-3 ①): 검색어(아이디·표시 이름)·역할·상태. '조회'를 눌러야 적용한다.
 * 100자를 넘는 검색어는 입력란 오류로 보이고 API를 부르지 않는다.
 */
export function MemberListConditionsCard({ conditions, serverError, onApply }: MemberListConditionsCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const keywordId = `${idPrefix}-keyword`;
  const [keyword, setKeyword] = useState(conditions.keyword);
  const [role, setRole] = useState<string>(conditions.role ?? '');
  const [status, setStatus] = useState<string>(conditions.status ?? '');
  const [clientErrors, setClientErrors] = useState<FieldErrors<QueryField> | null>(null);

  let errors: FormErrorState<QueryField> = emptyFormErrors();
  if (clientErrors) errors = clientFormErrors(clientErrors);
  else if (serverError && !isTransientError(serverError)) {
    errors = serverFormErrors(serverError, QUERY_FIELDS);
  }
  const { fields } = errors;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const check = checkMemberKeyword(keyword);
    if (!check.ok) {
      setClientErrors({ keyword: check.error });
      event.currentTarget.querySelector<HTMLInputElement>(`[id="${keywordId}"]`)?.focus();
      return;
    }
    setClientErrors(null);
    const applied = check.value ?? '';
    setKeyword(applied);
    onApply({ keyword: applied, role: roleOf(role), status: statusOf(status) });
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>조회 조건</h2>
      <FormAlert errors={errors} />
      <form className="query-form" onSubmit={handleSubmit} noValidate>
        <FormField
          id={keywordId}
          label="검색어"
          type="search"
          value={keyword}
          hint={`아이디·표시 이름 일부, ${MEMBER_KEYWORD_MAX_LENGTH}자 이하`}
          error={fields.keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
        <FormSelectField
          id={`${idPrefix}-role`}
          label="역할"
          value={role}
          error={fields.role}
          onChange={(event) => setRole(event.target.value)}
        >
          <option value="">전체</option>
          {ROLE_ORDER.map((item) => (
            <option key={item} value={item}>
              {ROLE_LABELS[item]}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField
          id={`${idPrefix}-status`}
          label="상태"
          value={status}
          error={fields.status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">전체</option>
          {STATUS_OPTIONS.map((item) => (
            <option key={item} value={item}>
              {ACCOUNT_STATUS_LABELS[item]}
            </option>
          ))}
        </FormSelectField>
        <div className="query-form__actions">
          <button type="submit" className="button">
            조회
          </button>
        </div>
      </form>
    </section>
  );
}
