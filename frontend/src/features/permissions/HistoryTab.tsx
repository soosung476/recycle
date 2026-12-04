import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type { ApiError, HistorySearchRequest, PageSize, PermissionHistoryKind, Role } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormAlert } from '../../components/form/FormAlert';
import { FormField } from '../../components/form/FormField';
import { FormSelectField } from '../../components/form/FormSelectField';
import {
  clientFormErrors,
  emptyFormErrors,
  type FieldErrors,
  type FormErrorState,
} from '../../components/form/formErrors';
import { ListPagination } from '../../components/ListPagination';
import { ROLE_ORDER } from '../members/memberRules';
import { HISTORY_FIELDS, historyRange, type HistoryField } from './historyRange';
import { useMenuOptions } from './menuOptions';
import { MenuSelectOptions } from './MenuSelectOptions';
import {
  actorLabel,
  HISTORY_KIND_LABELS,
  HISTORY_KIND_ORDER,
  historyChanges,
  historyResult,
  historyTarget,
  NONE,
  PERMISSIONS_MESSAGES,
  roleLabel,
  scopeLabel,
} from './permissionLabels';
import { useSearchPermissionHistoryQuery } from './permissionsApi';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;
const DEFAULT_PAGE_SIZE: PageSize = 20;

interface HistoryConditions {
  role: Role | null;
  menu_key: string | null;
  kind: PermissionHistoryKind | null;
  changed_from: string | null;
  changed_to: string | null;
}

const EMPTY_CONDITIONS: HistoryConditions = {
  role: null,
  menu_key: null,
  kind: null,
  changed_from: null,
  changed_to: null,
};

/** 서버 오류(INVALID_RANGE·INVALID_DATETIME 등)의 field를 그 입력란에 붙인다. */
const FIELDS = HISTORY_FIELDS;
type Field = HistoryField;

function roleOf(value: string): Role | null {
  return ROLE_ORDER.find((role) => role === value) ?? null;
}

function kindOf(value: string): PermissionHistoryKind | null {
  return HISTORY_KIND_ORDER.find((kind) => kind === value) ?? null;
}

interface ConditionsCardProps {
  serverError: ApiError | null;
  onApply: (conditions: HistoryConditions) => void;
}

function HistoryConditionsCard({ serverError, onApply }: ConditionsCardProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const { groups, failed: menuOptionsFailed } = useMenuOptions('all');
  const [role, setRole] = useState('');
  const [menu, setMenu] = useState('');
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [clientErrors, setClientErrors] = useState<FieldErrors<Field> | null>(null);

  let errors: FormErrorState<Field> = emptyFormErrors();
  if (clientErrors) errors = clientFormErrors(clientErrors);
  else if (serverError) {
    const field = FIELDS.find((name) => name === serverError.field);
    errors = field
      ? { fields: { [field]: serverError.message } as FieldErrors<Field>, general: null }
      : { fields: {}, general: serverError.message };
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const range = historyRange(from, to);
    if (!range.ok) {
      setClientErrors(range.errors);
      event.currentTarget.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    setClientErrors(null);
    onApply({
      role: roleOf(role),
      menu_key: menu === '' ? null : menu,
      kind: kindOf(kind),
      changed_from: range.changed_from,
      changed_to: range.changed_to,
    });
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>권한 이력 조회 조건</h2>
      <FormAlert errors={errors} />
      <form className="query-form" onSubmit={handleSubmit} noValidate>
        <FormSelectField id={`${idPrefix}-role`} label="대상 역할" value={role} error={errors.fields.role} onChange={(e) => setRole(e.target.value)}>
          <option value="">전체</option>
          {ROLE_ORDER.map((item) => (
            <option key={item} value={item}>
              {roleLabel(item)}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField
          id={`${idPrefix}-menu`}
          label="메뉴"
          value={menu}
          hint={menuOptionsFailed ? PERMISSIONS_MESSAGES.menuOptionsFailed : undefined}
          error={errors.fields.menu_key}
          onChange={(e) => setMenu(e.target.value)}
        >
          <option value="">전체</option>
          <MenuSelectOptions groups={groups} />
        </FormSelectField>
        <FormSelectField id={`${idPrefix}-kind`} label="종류" value={kind} error={errors.fields.kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">전체</option>
          {HISTORY_KIND_ORDER.map((item) => (
            <option key={item} value={item}>
              {HISTORY_KIND_LABELS[item]}
            </option>
          ))}
        </FormSelectField>
        <FormField
          id={`${idPrefix}-from`}
          label="시작일"
          type="date"
          value={from}
          hint="이 날 00:00부터(KST)"
          error={errors.fields.changed_from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <FormField
          id={`${idPrefix}-to`}
          label="종료일"
          type="date"
          value={to}
          hint="이 날 24:00까지(KST)"
          error={errors.fields.changed_to}
          onChange={(e) => setTo(e.target.value)}
        />
        <div className="query-form__actions">
          <button type="submit" className="button">
            검색
          </button>
        </div>
      </form>
    </section>
  );
}

/** 조건으로 고칠 수 있는 오류(400)인지. 네트워크·5xx는 다시 시도 안내로 보인다. */
function conditionError(error: unknown): ApiError | null {
  if (!error) return null;
  const apiError = toApiError(error);
  return !isTransientError(apiError) && apiError.status === 400 ? apiError : null;
}

/**
 * 권한 이력 탭(R-6): 조건(대상 역할·메뉴·종류·기간) 검색, 최신순 목록, 페이지 이동.
 * 기간은 KST 날짜이고 종료일을 포함한다(종료일 다음 날 00:00:00 미만).
 */
export function HistoryTab() {
  const idPrefix = useId();
  const listTitleId = `${idPrefix}-list-title`;
  const [conditions, setConditions] = useState<HistoryConditions>(EMPTY_CONDITIONS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const args: HistorySearchRequest = { ...conditions, page, size: pageSize };
  const query = useSearchPermissionHistoryQuery(args, QUERY_OPTIONS);
  const list = query.currentData ?? (query.isFetching ? query.data : undefined);
  const serverError = conditionError(query.error);

  function apply(next: HistoryConditions) {
    const same = (Object.keys(next) as (keyof HistoryConditions)[]).every((key) => next[key] === conditions[key]);
    if (same && page === 1) {
      void query.refetch();
      return;
    }
    setConditions(next);
    setPage(1);
  }

  let dataArea: ReactNode;
  if (list) {
    dataArea = (
      <>
        {list.items.length === 0 ? (
          <p className="dashboard-notice dashboard-notice--block">{PERMISSIONS_MESSAGES.historyEmpty}</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table permission-history-table">
              <caption className="visually-hidden">권한 이력 목록</caption>
              <thead>
                <tr>
                  <th scope="col">변경 시각</th>
                  <th scope="col">종류</th>
                  <th scope="col">대상</th>
                  <th scope="col">메뉴</th>
                  <th scope="col">범위</th>
                  <th scope="col">결과</th>
                  <th scope="col">변경 내용</th>
                  <th scope="col">변경자</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((item) => (
                  <tr key={item.id}>
                    <td className="time">{item.changed_at}</td>
                    <td>{HISTORY_KIND_LABELS[item.kind] ?? item.kind}</td>
                    <td>{historyTarget(item)}</td>
                    <td>{item.menu_name ?? NONE}</td>
                    <td>{item.scope ? scopeLabel(item.scope) : NONE}</td>
                    <td>{historyResult(item)}</td>
                    <td>{historyChanges(item)}</td>
                    <td>{actorLabel(item.changed_by_login_id, item.changed_by_display_name)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <ListPagination
          total={list.total}
          page={list.page}
          pageSize={list.size}
          unit="건"
          navLabel="권한 이력 페이지 이동"
          selectedPageSize={pageSize}
          onPage={setPage}
          onPageSize={(size) => {
            setPageSize(size);
            setPage(1);
          }}
        />
      </>
    );
  } else if (serverError) {
    dataArea = <p className="dashboard-notice">{PERMISSIONS_MESSAGES.checkConditions}</p>;
  } else if (query.isError) {
    dataArea = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    dataArea = <DelayedSpinner label={PERMISSIONS_MESSAGES.historyLoading} />;
  }

  return (
    <>
      <HistoryConditionsCard serverError={serverError} onApply={apply} />
      <section className="dashboard-card" aria-labelledby={listTitleId} aria-busy={query.isFetching}>
        <h2 id={listTitleId}>권한 이력 목록</h2>
        {dataArea}
      </section>
    </>
  );
}
