import { useId, useState } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type { ActionCell, PermissionCell, Role, RoleMenuPermission, RolePermissionsResponse, Scope } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { StatusBadge } from '../../components/StatusBadge';
import type { PermissionAccess } from './permissionAccess';
import {
  ACCESS_LABEL,
  ACTION_LABELS,
  ACTION_ORDER,
  PERMISSIONS_MESSAGES,
  roleLabel,
  scopeLabel,
} from './permissionLabels';
import {
  permissionsApi,
  ROLE_LIST_TAG,
  ROLE_PERMISSIONS_TAG,
  useChangePermissionMutation,
  usePermissionRolesQuery,
  useRolePermissionsQuery,
} from './permissionsApi';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;

/** 서버가 주는 구조 오류(400): 서버 문구를 그대로 보인다. */
const STRUCTURE_ERROR_CODES: ReadonlySet<string> = new Set([
  'MENU_FIXED',
  'MENU_AREA_MISMATCH',
  'PARENT_MENU_NOT_ASSIGNABLE',
  'ACTION_NOT_AVAILABLE',
]);

function cellKey(menuKey: string, scope: Scope): string {
  return `${menuKey}:${scope}`;
}

/** 메뉴 상태 배지: 고정·비활성(색+텍스트) */
function MenuBadges({ menu }: { menu: Pick<RoleMenuPermission, 'is_fixed' | 'is_active'> }) {
  return (
    <>
      {menu.is_fixed && (
        <>
          {' '}
          <StatusBadge tone="unknown" label={PERMISSIONS_MESSAGES.fixed} />
        </>
      )}
      {!menu.is_active && (
        <>
          {' '}
          <StatusBadge tone="warning" label={PERMISSIONS_MESSAGES.inactive} />
        </>
      )}
    </>
  );
}

type Notice = { tone: 'success' | 'error'; text: string };

interface PermissionTableProps {
  data: RolePermissionsResponse;
  canUpdate: boolean;
  pending: Readonly<Record<string, boolean>>;
  onToggle: (menu: RoleMenuPermission, scope: Scope, granted: boolean) => void;
}

/** 메뉴 트리 표: 상위 메뉴는 구분 행, 하위 메뉴는 '메뉴 접근' + 기능 7개 칸. 메뉴에 없는 기능은 '—' */
function PermissionTable({ data, canUpdate, pending, onToggle }: PermissionTableProps) {
  function checkbox(menu: RoleMenuPermission, scope: Scope, cell: PermissionCell) {
    const key = cellKey(menu.key, scope);
    const requested = pending[key];
    const checked = requested ?? cell.granted;
    return (
      <input
        type="checkbox"
        aria-label={`${menu.name} ${scopeLabel(scope)}`}
        checked={checked}
        disabled={!cell.editable || !canUpdate || requested !== undefined}
        onChange={() => onToggle(menu, scope, !checked)}
      />
    );
  }

  function actionCell(menu: RoleMenuPermission, action: (typeof ACTION_ORDER)[number]) {
    const cell: ActionCell | undefined = menu.actions.find((item) => item.action === action);
    if (!cell) {
      return (
        <td key={action} className="permission-table__none">
          —
        </td>
      );
    }
    return <td key={action}>{checkbox(menu, action, cell)}</td>;
  }

  const columnCount = 2 + ACTION_ORDER.length;
  return (
    <div className="table-scroll">
      <table className="data-table permission-table">
        <caption className="visually-hidden">{`${data.name} 권한`}</caption>
        <thead>
          <tr>
            <th scope="col">메뉴</th>
            <th scope="col">{ACCESS_LABEL}</th>
            {ACTION_ORDER.map((action) => (
              <th key={action} scope="col">
                {ACTION_LABELS[action]}
              </th>
            ))}
          </tr>
        </thead>
        {data.menus.map((parent) => (
          <tbody key={parent.key}>
            <tr className="permission-table__group">
              <th scope="colgroup" colSpan={columnCount}>
                {parent.name}
                <MenuBadges menu={parent} />
              </th>
            </tr>
            {parent.children.map((menu) => (
              <tr key={menu.key} data-menu-key={menu.key}>
                <th scope="row" className="permission-table__menu">
                  {menu.name}
                  <MenuBadges menu={menu} />
                </th>
                <td>{menu.access ? checkbox(menu, 'access', menu.access) : '—'}</td>
                {ACTION_ORDER.map((action) => actionCell(menu, action))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** 고른 역할의 권한 표와 칸 변경(요청 중 그 칸만 잠그고, 실패하면 서버 값으로 돌린다) */
function RolePermissionsCard({ role, canUpdate }: { role: Role; canUpdate: boolean }) {
  const dispatch = useAppDispatch();
  const titleId = useId();
  const query = useRolePermissionsQuery(role, QUERY_OPTIONS);
  const [changePermission] = useChangePermissionMutation();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<Notice | null>(null);
  const data = query.currentData ?? (query.isFetching ? query.data : undefined);

  function refetchRoles() {
    dispatch(permissionsApi.util.invalidateTags([ROLE_LIST_TAG, { type: ROLE_PERMISSIONS_TAG, id: role }]));
  }

  async function toggle(menu: RoleMenuPermission, scope: Scope, granted: boolean) {
    const key = cellKey(menu.key, scope);
    setPending((current) => ({ ...current, [key]: granted }));
    setNotice(null);
    try {
      const result = await changePermission({ role, menuKey: menu.key, scope, granted }).unwrap();
      const what = `${roleLabel(role)} · ${menu.name} ${scopeLabel(scope)}`;
      setNotice({
        tone: 'success',
        text: result.changed
          ? `${what} 권한을 ${result.granted ? '부여' : '회수'}했습니다.`
          : `${what} 권한은 이미 ${result.granted ? '부여' : '회수'}된 상태입니다.`,
      });
    } catch (caught) {
      const error = toApiError(caught);
      let text: string = error.message;
      if (isTransientError(error)) text = REQUEST_FAILED_MESSAGE;
      else if (error.status === 403) {
        text = PERMISSIONS_MESSAGES.forbidden;
        refetchRoles();
      } else if (error.status === 404) {
        text = PERMISSIONS_MESSAGES.roleNotFound;
        refetchRoles();
      } else if (error.status === 409 && error.code === 'CONCURRENT_UPDATE') {
        text = PERMISSIONS_MESSAGES.concurrent;
      } else if (error.status === 400 && STRUCTURE_ERROR_CODES.has(error.code)) {
        text = error.message;
      }
      setNotice({ tone: 'error', text });
    } finally {
      setPending((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
    }
  }

  let content;
  if (data) {
    content = <PermissionTable data={data} canUpdate={canUpdate} pending={pending} onToggle={toggle} />;
  } else if (query.isError) {
    content = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    content = <DelayedSpinner label={PERMISSIONS_MESSAGES.roleLoading} />;
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId} aria-busy={query.isFetching}>
      <h2 id={titleId}>{`${roleLabel(role)} 권한`}</h2>
      <p className="dashboard-card__lead">{PERMISSIONS_MESSAGES.accessNote}</p>
      {notice && (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className={notice.tone === 'error' ? 'form-alert' : 'form-success'}>
          {notice.text}
        </p>
      )}
      {content}
    </section>
  );
}

/**
 * 역할별 권한 탭(R-4): 역할 4개(관리 가능 여부)를 고르면 그 역할의 메뉴 접근권·기능 실행권 표를 보인다.
 * 칸은 서버 `editable`과 요청자의 admin_permissions update가 모두 있어야 바꿀 수 있다.
 */
export function RolesTab({ access }: { access: PermissionAccess }) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const rolesQuery = usePermissionRolesQuery(undefined, QUERY_OPTIONS);
  const [role, setRole] = useState<Role | null>(null);
  const roles = rolesQuery.currentData?.roles ?? rolesQuery.data?.roles;

  let picker;
  if (roles) {
    picker = (
      <fieldset className="role-picker">
        <legend>역할</legend>
        {roles.map((item) => (
          <div key={item.role} className="role-picker__option">
            <input
              type="radio"
              id={`${idPrefix}-role-${item.role}`}
              name={`${idPrefix}-role`}
              value={item.role}
              checked={role === item.role}
              onChange={() => setRole(item.role)}
            />
            <label htmlFor={`${idPrefix}-role-${item.role}`}>{item.name}</label>
            {item.manageable && (
              <>
                {' '}
                <StatusBadge tone="normal" label={PERMISSIONS_MESSAGES.manageable} />
              </>
            )}
          </div>
        ))}
      </fieldset>
    );
  } else if (rolesQuery.isError) {
    picker = <ErrorNotice onRetry={() => void rolesQuery.refetch()} retrying={rolesQuery.isFetching} />;
  } else {
    picker = <DelayedSpinner label={PERMISSIONS_MESSAGES.rolesLoading} />;
  }

  return (
    <>
      <section className="dashboard-card" aria-labelledby={titleId} aria-busy={rolesQuery.isFetching}>
        <h2 id={titleId}>역할 선택</h2>
        {!access.update && <p className="dashboard-notice">{PERMISSIONS_MESSAGES.readOnly}</p>}
        {picker}
        {roles && role === null && <p className="dashboard-notice">{PERMISSIONS_MESSAGES.chooseRole}</p>}
      </section>
      {role && <RolePermissionsCard key={role} role={role} canUpdate={access.update} />}
    </>
  );
}
