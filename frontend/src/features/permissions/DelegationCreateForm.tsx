import { skipToken } from '@reduxjs/toolkit/query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import type { CreateDelegationRequest, Role, Scope } from '../../api/types';
import { FormAlert } from '../../components/form/FormAlert';
import {
  clientFormErrors,
  emptyFormErrors,
  hasFieldErrors,
  REQUEST_FAILED_MESSAGE,
  type FieldErrors,
  type FormErrorState,
} from '../../components/form/formErrors';
import { FormSelectField } from '../../components/form/FormSelectField';
import { ROLE_ORDER } from '../members/memberRules';
import { assignableMenus } from './menuOptions';
import { granteeOptions, PERMISSIONS_MESSAGES, roleLabel, scopeLabel, targetOptions } from './permissionLabels';
import { useCreateDelegationMutation, useRolePermissionsQuery } from './permissionsApi';

const FIELDS = ['grantee_role', 'target_role', 'menu_key', 'scope'] as const;
type Field = (typeof FIELDS)[number];

function roleOf(value: string): Role | null {
  return ROLE_ORDER.find((role) => role === value) ?? null;
}

/** 서버 오류 → 폼 오류. field가 이 폼의 입력란이면 그 입력란에, 아니면 폼 위에 보인다. */
function serverErrors(caught: unknown): FormErrorState<Field> {
  const error = toApiError(caught);
  if (isTransientError(error)) return { fields: {}, general: REQUEST_FAILED_MESSAGE };
  if (error.status === 409 && error.code === 'DUPLICATE_DELEGATION') {
    return { fields: {}, general: PERMISSIONS_MESSAGES.duplicateDelegation };
  }
  if (error.status === 409 && error.code === 'CONCURRENT_UPDATE') {
    return { fields: {}, general: PERMISSIONS_MESSAGES.concurrent };
  }
  if (error.status === 403) return { fields: {}, general: PERMISSIONS_MESSAGES.delegationForbidden };
  const field = FIELDS.find((name) => name === error.field);
  if (field) return { fields: { [field]: error.message } as FieldErrors<Field>, general: null };
  return { fields: {}, general: error.message };
}

interface DelegationCreateFormProps {
  requester: Role;
  onCreated: () => void;
  onCancel: () => void;
}

/**
 * 위임 추가 폼(R-5): 위임받는 역할(요청자보다 낮고 user 아님) → 대상 역할(위임받는 역할보다 낮음) →
 * 메뉴(`GET roles/{대상 역할}`의 고정 아닌 하위 메뉴) → 범위('메뉴 접근' + 그 메뉴의 사용 가능한 기능).
 */
export function DelegationCreateForm({ requester, onCreated, onCancel }: DelegationCreateFormProps) {
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const formRef = useRef<HTMLFormElement>(null);
  const [grantee, setGrantee] = useState('');
  const [target, setTarget] = useState('');
  const [menuKey, setMenuKey] = useState('');
  const [scope, setScope] = useState('');
  const [errors, setErrors] = useState<FormErrorState<Field>>(emptyFormErrors);
  const [createDelegation, { isLoading }] = useCreateDelegationMutation();

  const granteeRole = roleOf(grantee);
  const targetRole = roleOf(target);
  const targets = granteeRole ? targetOptions(granteeRole) : [];
  const targetTree = useRolePermissionsQuery(targetRole ?? skipToken);
  const menus = targetRole && targetTree.data?.role === targetRole ? assignableMenus(targetTree.data.menus) : [];
  const menu = menus.find((item) => item.key === menuKey) ?? null;
  const scopes: Scope[] = menu ? ['access', ...menu.actions.map((cell) => cell.action)] : [];

  useEffect(() => {
    if (!hasFieldErrors(errors)) return;
    formRef.current?.querySelector<HTMLSelectElement>('[aria-invalid="true"]')?.focus();
  }, [errors]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const missing: FieldErrors<Field> = {};
    if (!granteeRole) missing.grantee_role = PERMISSIONS_MESSAGES.choose;
    if (!targetRole) missing.target_role = PERMISSIONS_MESSAGES.choose;
    if (!menu) missing.menu_key = PERMISSIONS_MESSAGES.choose;
    if (!scopes.includes(scope as Scope)) missing.scope = PERMISSIONS_MESSAGES.choose;
    if (!granteeRole || !targetRole || !menu || Object.keys(missing).length > 0) {
      setErrors(clientFormErrors(missing));
      return;
    }
    setErrors(emptyFormErrors());
    const body: CreateDelegationRequest = {
      grantee_role: granteeRole,
      target_role: targetRole,
      menu_key: menu.key,
      scope: scope as Scope,
    };
    try {
      await createDelegation(body).unwrap();
      onCreated();
    } catch (caught) {
      setErrors(serverErrors(caught));
    }
  }

  return (
    <section className="dashboard-card" aria-labelledby={titleId}>
      <h2 id={titleId}>{PERMISSIONS_MESSAGES.addDelegation}</h2>
      <FormAlert errors={errors} />
      <form ref={formRef} className="query-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <FormSelectField
          id={`${idPrefix}-grantee`}
          label="위임받는 역할"
          value={grantee}
          error={errors.fields.grantee_role}
          onChange={(event) => {
            const next = roleOf(event.target.value);
            setGrantee(event.target.value);
            if (!next || !targetOptions(next).some((role) => role === targetRole)) {
              setTarget('');
              setMenuKey('');
              setScope('');
            }
          }}
        >
          <option value="">선택</option>
          {granteeOptions(requester).map((role) => (
            <option key={role} value={role}>
              {roleLabel(role)}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField
          id={`${idPrefix}-target`}
          label="대상 역할"
          value={target}
          error={errors.fields.target_role}
          disabled={targets.length === 0}
          onChange={(event) => {
            setTarget(event.target.value);
            setMenuKey('');
            setScope('');
          }}
        >
          <option value="">선택</option>
          {targets.map((role) => (
            <option key={role} value={role}>
              {roleLabel(role)}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField
          id={`${idPrefix}-menu`}
          label="메뉴"
          value={menuKey}
          error={errors.fields.menu_key}
          disabled={menus.length === 0}
          onChange={(event) => {
            setMenuKey(event.target.value);
            setScope('');
          }}
        >
          <option value="">선택</option>
          {menus.map((item) => (
            <option key={item.key} value={item.key}>
              {item.name}
            </option>
          ))}
        </FormSelectField>
        <FormSelectField
          id={`${idPrefix}-scope`}
          label="범위"
          value={scope}
          error={errors.fields.scope}
          disabled={scopes.length === 0}
          onChange={(event) => setScope(event.target.value)}
        >
          <option value="">선택</option>
          {scopes.map((item) => (
            <option key={item} value={item}>
              {scopeLabel(item)}
            </option>
          ))}
        </FormSelectField>
        <div className="query-form__actions form-actions">
          <button type="submit" className="button" disabled={isLoading}>
            추가
          </button>
          <button type="button" className="button button--secondary" onClick={onCancel} disabled={isLoading}>
            취소
          </button>
        </div>
      </form>
    </section>
  );
}
