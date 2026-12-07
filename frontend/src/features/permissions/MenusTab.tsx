import { useId, useRef, useState } from 'react';
import { api } from '../../api/api';
import { isTransientError, toApiError } from '../../api/errors';
import type { AdminMenuNode, MenuArea, UpdateMenuRequest } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { DelayedSpinner } from '../../components/DelayedSpinner';
import { ErrorNotice } from '../../components/ErrorNotice';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { StatusBadge } from '../../components/StatusBadge';
import { stripLikeServer } from '../../lib/strip';
import { characterLength } from '../account/validation';
import { menusUpdated } from '../auth/authSlice';
import { ConfirmPanel } from '../members/ConfirmPanel';
import { AREA_LABELS } from './menuOptions';
import { PERMISSIONS_MESSAGES } from './permissionLabels';
import { useAdminMenusQuery, useUpdateMenuMutation } from './permissionsApi';

const QUERY_OPTIONS = { refetchOnMountOrArgChange: true } as const;
const MENU_NAME_MAX = 50;
const SORT_ORDER_MAX = 2_147_483_647;
const SORT_ORDER_PATTERN = /^\d+$/;
const AREA_ORDER: readonly MenuArea[] = ['user', 'admin'];

/** 끄면 권한·메뉴 관리 화면이 사이드바·탭에서 사라지는 메뉴(최고관리자 잠김 방지 안내 대상) */
const LOCKOUT_MENU_KEYS: ReadonlySet<string> = new Set(['admin_permissions', 'admin_system']);

const ROW_FIELDS = ['name', 'sort_order', 'is_active'] as const;
type RowField = (typeof ROW_FIELDS)[number];
type RowErrors = Partial<Record<RowField, string>> & { general?: string };

type Notice = { tone: 'success' | 'error'; text: string };

function parseSortOrder(raw: string): number | null {
  const value = raw.trim();
  if (!SORT_ORDER_PATTERN.test(value)) return null;
  const parsed = Number(value);
  return parsed <= SORT_ORDER_MAX ? parsed : null;
}

interface MenuRowProps {
  node: AdminMenuNode;
  child: boolean;
  onSaved: (name: string) => void;
  onNotFound: () => void;
}

/** 메뉴 한 행: 이름·순서·활성 입력과 저장. 바뀐 항목만 PATCH한다. */
function MenuRow({ node, child, onSaved, onNotFound }: MenuRowProps) {
  const idPrefix = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const orderRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(node.name);
  const [sortOrder, setSortOrder] = useState(String(node.sort_order));
  const [active, setActive] = useState(node.is_active);
  const [errors, setErrors] = useState<RowErrors>({});
  const [confirming, setConfirming] = useState(false);
  const [updateMenu, { isLoading }] = useUpdateMenuMutation();

  const nameValue = stripLikeServer(name);
  const nameChanged = nameValue !== node.name;
  const parsedOrder = parseSortOrder(sortOrder);
  const orderChanged = parsedOrder !== node.sort_order;
  const activeChanged = active !== node.is_active;
  const dirty = nameChanged || orderChanged || activeChanged;

  const errorId = (field: RowField) => `${idPrefix}-${field}-error`;

  function validate(): { body: UpdateMenuRequest } | { errors: RowErrors } {
    const found: RowErrors = {};
    const body: UpdateMenuRequest = {};
    if (nameChanged) {
      if (nameValue === '') found.name = PERMISSIONS_MESSAGES.menuNameRequired;
      else if (characterLength(nameValue) > MENU_NAME_MAX) found.name = PERMISSIONS_MESSAGES.menuNameTooLong;
      else body.name = nameValue;
    }
    if (orderChanged) {
      if (parsedOrder === null) found.sort_order = PERMISSIONS_MESSAGES.sortOrderInvalid;
      else body.sort_order = parsedOrder;
    }
    if (activeChanged) body.is_active = active;
    return Object.keys(found).length > 0 ? { errors: found } : { body };
  }

  async function send(body: UpdateMenuRequest) {
    setErrors({});
    try {
      await updateMenu({ menuKey: node.key, body }).unwrap();
      setConfirming(false);
      onSaved(body.name ?? node.name);
    } catch (caught) {
      setConfirming(false);
      const error = toApiError(caught);
      if (isTransientError(error)) {
        setErrors({ general: REQUEST_FAILED_MESSAGE });
      } else if (error.status === 404) {
        onNotFound();
      } else {
        const field = ROW_FIELDS.find((item) => item === error.field);
        setErrors(field ? { [field]: error.message } : { general: error.message });
        if (field === 'name') nameRef.current?.focus();
        if (field === 'sort_order') orderRef.current?.focus();
      }
    }
  }

  function save() {
    const checked = validate();
    if ('errors' in checked) {
      setErrors(checked.errors);
      if (checked.errors.name) nameRef.current?.focus();
      else if (checked.errors.sort_order) orderRef.current?.focus();
      return;
    }
    if (checked.body.is_active === false && LOCKOUT_MENU_KEYS.has(node.key)) {
      setErrors({});
      setConfirming(true);
      return;
    }
    void send(checked.body);
  }

  function describedBy(field: RowField): string | undefined {
    return errors[field] ? errorId(field) : undefined;
  }

  return (
    <>
      <tr data-menu-key={node.key} className={child ? 'menu-settings__child' : 'menu-settings__parent'}>
        <th scope="row" className="menu-settings__menu">
          <span className="menu-settings__name">{node.name}</span>
          <span className="menu-settings__key">{node.path ?? node.key}</span>
        </th>
        <td>
          <input
            ref={nameRef}
            type="text"
            className="menu-settings__input"
            aria-label={`${node.name} 이름`}
            value={name}
            maxLength={200}
            aria-invalid={errors.name ? true : undefined}
            aria-describedby={describedBy('name')}
            onChange={(event) => setName(event.target.value)}
          />
          {errors.name && (
            <p id={errorId('name')} className="form-field__error">
              {errors.name}
            </p>
          )}
        </td>
        <td>
          <input
            ref={orderRef}
            type="text"
            inputMode="numeric"
            className="menu-settings__input menu-settings__input--order"
            aria-label={`${node.name} 순서`}
            value={sortOrder}
            aria-invalid={errors.sort_order ? true : undefined}
            aria-describedby={describedBy('sort_order')}
            onChange={(event) => setSortOrder(event.target.value)}
          />
          {errors.sort_order && (
            <p id={errorId('sort_order')} className="form-field__error">
              {errors.sort_order}
            </p>
          )}
        </td>
        <td>
          <input
            type="checkbox"
            aria-label={`${node.name} 활성`}
            checked={active}
            disabled={node.is_fixed}
            aria-invalid={errors.is_active ? true : undefined}
            aria-describedby={describedBy('is_active')}
            onChange={(event) => setActive(event.target.checked)}
          />
          {node.is_fixed && (
            <>
              {' '}
              <StatusBadge tone="neutral" label={PERMISSIONS_MESSAGES.fixed} />
            </>
          )}
          {!node.is_active && (
            <>
              {' '}
              <StatusBadge tone="warning" label={PERMISSIONS_MESSAGES.inactive} />
            </>
          )}
          {errors.is_active && (
            <p id={errorId('is_active')} className="form-field__error">
              {errors.is_active}
            </p>
          )}
        </td>
        <td>
          <button
            type="button"
            className="button button--small"
            aria-label={`${node.name} 저장`}
            disabled={!dirty || isLoading || confirming}
            onClick={save}
          >
            저장
          </button>
          {errors.general && (
            <p role="alert" className="form-field__error">
              {errors.general}
            </p>
          )}
        </td>
      </tr>
      {confirming && (
        <tr>
          <td colSpan={5}>
            <ConfirmPanel
              title={`${node.name} 비활성화 확인`}
              confirmLabel="비활성으로 저장"
              danger
              busy={isLoading}
              onConfirm={() => {
                const checked = validate();
                if ('body' in checked) void send(checked.body);
              }}
              onCancel={() => setConfirming(false)}
            >
              <p>{PERMISSIONS_MESSAGES.lockoutWarning}</p>
            </ConfirmPanel>
          </td>
        </tr>
      )}
    </>
  );
}

/** 저장한 값으로 행을 새로 그리도록 서버 값을 키에 넣는다. */
function rowKey(node: AdminMenuNode): string {
  return `${node.key}:${node.name}:${node.sort_order}:${String(node.is_active)}`;
}

function AreaSection({
  area,
  menus,
  onSaved,
  onNotFound,
}: {
  area: MenuArea;
  menus: readonly AdminMenuNode[];
  onSaved: (name: string) => void;
  onNotFound: () => void;
}) {
  const titleId = useId();
  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>{AREA_LABELS[area]}</h2>
      <div className="table-scroll">
        <table className="data-table menu-settings">
          <caption className="visually-hidden">{`${AREA_LABELS[area]} 메뉴`}</caption>
          <thead>
            <tr>
              <th scope="col">메뉴</th>
              <th scope="col">이름</th>
              <th scope="col">순서</th>
              <th scope="col">활성</th>
              <th scope="col">저장</th>
            </tr>
          </thead>
          <tbody>
            {menus.flatMap((parent) => [
              <MenuRow key={rowKey(parent)} node={parent} child={false} onSaved={onSaved} onNotFound={onNotFound} />,
              ...parent.children.map((childNode) => (
                <MenuRow key={rowKey(childNode)} node={childNode} child onSaved={onSaved} onNotFound={onNotFound} />
              )),
            ])}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * 메뉴 설정 탭(R-7, 최고관리자): 사용자 영역·관리자 영역 메뉴의 이름·순서·활성을 바꾼다(메뉴 추가·삭제 없음, K9).
 * 저장하면 트리를 다시 받고 내 메뉴(`GET /api/v1/auth/permissions`)도 다시 받아 사이드바를 바로 바꾼다.
 */
export function MenusTab() {
  const dispatch = useAppDispatch();
  const query = useAdminMenusQuery(undefined, QUERY_OPTIONS);
  const [notice, setNotice] = useState<Notice | null>(null);
  const tree = query.currentData ?? (query.isFetching ? query.data : undefined);

  async function reloadMyMenus() {
    const result = await dispatch(
      api.endpoints.permissions.initiate(undefined, { subscribe: false, forceRefetch: true }),
    );
    if (result.data) dispatch(menusUpdated(result.data.menus));
  }

  function handleSaved(name: string) {
    setNotice({ tone: 'success', text: `${name}: ${PERMISSIONS_MESSAGES.menuSaved}` });
    void reloadMyMenus();
  }

  function handleNotFound() {
    setNotice({ tone: 'error', text: PERMISSIONS_MESSAGES.menuNotFound });
    void query.refetch();
  }

  let content;
  if (tree) {
    content = AREA_ORDER.map((area) => (
      <AreaSection
        key={area}
        area={area}
        menus={tree.menus.filter((menu) => menu.area === area)}
        onSaved={handleSaved}
        onNotFound={handleNotFound}
      />
    ));
  } else if (query.isError) {
    content = <ErrorNotice onRetry={() => void query.refetch()} retrying={query.isFetching} />;
  } else {
    content = <DelayedSpinner label={PERMISSIONS_MESSAGES.menusLoading} />;
  }

  return (
    <div className="menu-settings-tab" aria-busy={query.isFetching}>
      {notice && (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className={notice.tone === 'error' ? 'form-alert' : 'form-success'}>
          {notice.text}
        </p>
      )}
      {content}
    </div>
  );
}
