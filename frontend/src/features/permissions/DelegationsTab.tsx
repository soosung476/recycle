import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type { DelegationItem, DelegationSearchRequest, PageSize, Role } from '../../api/types';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormSelectField } from '../../components/form/FormSelectField';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { ListPagination } from '../../components/ListPagination';
import { StatusBadge } from '../../components/StatusBadge';
import { ConfirmPanel } from '../members/ConfirmPanel';
import { ROLE_ORDER } from '../members/memberRules';
import { DelegationCreateForm } from './DelegationCreateForm';
import { useMenuOptions } from './menuOptions';
import { MenuSelectOptions } from './MenuSelectOptions';
import { canChangeDelegation, type PermissionAccess } from './permissionAccess';
import { actorLabel, PERMISSIONS_MESSAGES, roleLabel, scopeLabel } from './permissionLabels';
import { useSearchDelegationsQuery, useUpdateDelegationMutation } from './permissionsApi';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;
const DEFAULT_PAGE_SIZE: PageSize = 20;

interface DelegationConditions {
  grantee_role: Role | null;
  target_role: Role | null;
  menu_key: string | null;
  is_active: boolean | null;
}

const EMPTY_CONDITIONS: DelegationConditions = { grantee_role: null, target_role: null, menu_key: null, is_active: null };

function roleOf(value: string): Role | null {
  return ROLE_ORDER.find((role) => role === value) ?? null;
}

function activeOf(value: string): boolean | null {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function DelegationConditionsCard({ onApply }: { onApply: (conditions: DelegationConditions) => void }) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const { groups, failed: menuOptionsFailed } = useMenuOptions('assignable');
  const [grantee, setGrantee] = useState('');
  const [target, setTarget] = useState('');
  const [menu, setMenu] = useState('');
  const [active, setActive] = useState('');

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onApply({
      grantee_role: roleOf(grantee),
      target_role: roleOf(target),
      menu_key: menu === '' ? null : menu,
      is_active: activeOf(active),
    });
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>위임 조회 조건</h2>
      <form className="query-form" onSubmit={handleSubmit} noValidate>
        <FormSelectField id={`${idPrefix}-grantee`} label="위임받는 역할" value={grantee} onChange={(e) => setGrantee(e.target.value)}>
          <option value="">전체</option>
          {ROLE_ORDER.map((role) => (
            <option key={role} value={role}>
              {roleLabel(role)}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField id={`${idPrefix}-target`} label="대상 역할" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">전체</option>
          {ROLE_ORDER.map((role) => (
            <option key={role} value={role}>
              {roleLabel(role)}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField
          id={`${idPrefix}-menu`}
          label="메뉴"
          value={menu}
          hint={menuOptionsFailed ? PERMISSIONS_MESSAGES.menuOptionsFailed : undefined}
          onChange={(e) => setMenu(e.target.value)}
        >
          <option value="">전체</option>
          <MenuSelectOptions groups={groups} />
        </FormSelectField>
        <FormSelectField id={`${idPrefix}-active`} label="유효 여부" value={active} onChange={(e) => setActive(e.target.value)}>
          <option value="">전체</option>
          <option value="true">유효</option>
          <option value="false">무효</option>
        </FormSelectField>
        <div className="query-form__actions">
          <button type="submit" className="button">
            검색
          </button>
        </div>
      </form>
    </section>
  );
}

function ActiveBadge({ active }: { active: boolean }) {
  return <StatusBadge tone={active ? 'normal' : 'warning'} label={active ? '유효' : '무효'} />;
}

function delegationSummary(item: DelegationItem): string {
  return `${roleLabel(item.grantee_role)} → ${roleLabel(item.target_role)} · ${item.menu_name} · ${scopeLabel(item.scope)}`;
}

type Notice = { tone: 'success' | 'error'; text: string };

function updateErrorText(caught: unknown): string {
  const error = toApiError(caught);
  if (isTransientError(error)) return REQUEST_FAILED_MESSAGE;
  if (error.status === 403) return PERMISSIONS_MESSAGES.delegationForbidden;
  if (error.status === 404) return PERMISSIONS_MESSAGES.delegationNotFound;
  if (error.status === 409 && error.code === 'CONCURRENT_UPDATE') return PERMISSIONS_MESSAGES.concurrent;
  return error.message;
}

/**
 * 위임 탭(R-5): 조건 검색, 목록(위임받는 역할·대상 역할·메뉴·범위·유효 여부·마지막 변경자·변경 시각), 페이지 이동.
 * 최고관리자·중간관리자이고 admin_permissions update가 있으면 '위임 추가'와 행별 '유효로/무효로'를 보인다.
 * 무효로 바꿀 때는 화면 안 확인 단계와 '이미 바꾼 권한은 그대로 남습니다'(K4) 안내를 거친다.
 */
export function DelegationsTab({ access }: { access: PermissionAccess }) {
  const idPrefix = useId();
  const listTitleId = `${idPrefix}-list-title`;
  const [conditions, setConditions] = useState<DelegationConditions>(EMPTY_CONDITIONS);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<PageSize>(DEFAULT_PAGE_SIZE);
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState<DelegationItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [updateDelegation] = useUpdateDelegationMutation();

  const listArgs: DelegationSearchRequest = { ...conditions, page, size: pageSize };
  const query = useSearchDelegationsQuery(listArgs, QUERY_OPTIONS);
  const list = query.currentData ?? (query.isFetching ? query.data : undefined);

  function apply(next: DelegationConditions) {
    setNotice(null);
    setConfirming(null);
    const same =
      next.grantee_role === conditions.grantee_role &&
      next.target_role === conditions.target_role &&
      next.menu_key === conditions.menu_key &&
      next.is_active === conditions.is_active &&
      page === 1;
    if (same) {
      void query.refetch();
      return;
    }
    setConditions(next);
    setPage(1);
  }

  async function changeActive(item: DelegationItem, isActive: boolean) {
    setBusyId(item.id);
    setNotice(null);
    try {
      await updateDelegation({ id: item.id, isActive, listArgs }).unwrap();
      setNotice({
        tone: 'success',
        text: isActive ? PERMISSIONS_MESSAGES.delegationActivated : PERMISSIONS_MESSAGES.delegationDeactivated,
      });
      setConfirming(null);
    } catch (caught) {
      setNotice({ tone: 'error', text: updateErrorText(caught) });
      setConfirming(null);
      const error = toApiError(caught);
      if (error.status === 404) void query.refetch();
    } finally {
      setBusyId(null);
    }
  }

  let dataArea: ReactNode;
  if (list) {
    dataArea = (
      <>
        {list.items.length === 0 ? (
          <p className="dashboard-notice dashboard-notice--block">{PERMISSIONS_MESSAGES.delegationsEmpty}</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table delegation-table">
              <caption className="visually-hidden">위임 목록</caption>
              <thead>
                <tr>
                  <th scope="col">위임받는 역할</th>
                  <th scope="col">대상 역할</th>
                  <th scope="col">메뉴</th>
                  <th scope="col">범위</th>
                  <th scope="col">유효 여부</th>
                  <th scope="col">마지막 변경자</th>
                  <th scope="col">변경 시각</th>
                  {access.canDelegate && <th scope="col">변경</th>}
                </tr>
              </thead>
              <tbody>
                {list.items.map((item) => (
                  <tr key={item.id} data-delegation-id={item.id}>
                    <td>{roleLabel(item.grantee_role)}</td>
                    <td>{roleLabel(item.target_role)}</td>
                    <td>{item.menu_name}</td>
                    <td>{scopeLabel(item.scope)}</td>
                    <td>
                      <ActiveBadge active={item.is_active} />
                    </td>
                    <td>{actorLabel(item.changed_by_login_id, item.changed_by_display_name)}</td>
                    <td className="time">{item.changed_at}</td>
                    {access.canDelegate && (
                      <td>
                        {canChangeDelegation(access.role, item.grantee_role) && (
                          <button
                            type="button"
                            className="button button--secondary button--small"
                            disabled={busyId !== null}
                            onClick={() => {
                              setNotice(null);
                              if (item.is_active) setConfirming(item);
                              else void changeActive(item, true);
                            }}
                          >
                            {item.is_active ? '무효로' : '유효로'}
                          </button>
                        )}
                      </td>
                    )}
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
          navLabel="위임 페이지 이동"
          selectedPageSize={pageSize}
          onPage={(next) => {
            setNotice(null);
            setPage(next);
          }}
          onPageSize={(size) => {
            setNotice(null);
            setPageSize(size);
            setPage(1);
          }}
        />
      </>
    );
  } else if (query.isError) {
    dataArea = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    dataArea = <DelayedSpinner label={PERMISSIONS_MESSAGES.delegationsLoading} />;
  }

  return (
    <>
      {access.canDelegate && (
        <div className="form-actions">
          <button type="button" className="button" aria-expanded={creating} onClick={() => setCreating((open) => !open)}>
            {PERMISSIONS_MESSAGES.addDelegation}
          </button>
        </div>
      )}
      {access.canDelegate && creating && access.role && (
        <DelegationCreateForm
          requester={access.role}
          onCreated={() => {
            setCreating(false);
            setNotice({ tone: 'success', text: PERMISSIONS_MESSAGES.delegationAdded });
          }}
          onCancel={() => setCreating(false)}
        />
      )}
      <DelegationConditionsCard onApply={apply} />
      <section className="dashboard-card" aria-labelledby={listTitleId} aria-busy={query.isFetching}>
        <h2 id={listTitleId}>위임 목록</h2>
        {notice && (
          <p role={notice.tone === 'error' ? 'alert' : 'status'} className={notice.tone === 'error' ? 'form-alert' : 'form-success'}>
            {notice.text}
          </p>
        )}
        {confirming && (
          <ConfirmPanel
            title="위임 무효화 확인"
            confirmLabel="무효로 바꾸기"
            danger
            busy={busyId !== null}
            onConfirm={() => void changeActive(confirming, false)}
            onCancel={() => setConfirming(null)}
          >
            <p>{`${delegationSummary(confirming)} 위임을 무효로 바꿉니다.`}</p>
            <p>{PERMISSIONS_MESSAGES.deactivateNote}</p>
          </ConfirmPanel>
        )}
        {dataArea}
      </section>
    </>
  );
}
