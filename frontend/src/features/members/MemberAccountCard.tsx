import { useEffect, useId, useRef, useState } from 'react';
import { isTransientError, toApiError } from '../../api/errors';
import { isAdminRole, type AdminMemberDetail, type Role } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { REQUEST_FAILED_MESSAGE } from '../../components/form/formErrors';
import { FormSelectField } from '../../components/form/FormSelectField';
import { labelOf, ROLE_LABELS } from '../account/accountLabels';
import { ConfirmPanel } from './ConfirmPanel';
import {
  membersApi,
  useChangeMemberRoleMutation,
  useChangeMemberStatusMutation,
  useDeleteMemberMutation,
} from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';

type ConfirmKind = 'deactivate' | 'role' | 'temporary-password' | 'delete';
type BusyKind = ConfirmKind | 'activate';

/** 이 카드에서 보일 조작(요청자 실행권 ∧ manageable, 역할은 고를 역할이 있을 때만) */
export interface MemberAccountAbilities {
  status: boolean;
  /** 고를 수 있는 역할(높은 역할부터). 비면 역할 변경을 숨긴다. */
  roles: readonly Role[];
  temporaryPassword: boolean;
  delete: boolean;
}

interface TemporaryPasswordResultProps {
  password: string;
  onClose: () => void;
}

/**
 * 발급한 임시 비밀번호(R-9). 컴포넌트 지역 상태로만 받아 한 번 보인다(스토어·URL·저장소·콘솔에 남기지 않는다).
 * 클립보드 API가 없으면 '복사'를 숨긴다.
 */
function TemporaryPasswordResult({ password, onClose }: TemporaryPasswordResultProps) {
  const titleId = useId();
  const regionRef = useRef<HTMLDivElement>(null);
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null);
  const canCopy = typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function';

  useEffect(() => {
    regionRef.current?.focus();
  }, []);

  function copy() {
    navigator.clipboard.writeText(password).then(
      () => setCopyResult('copied'),
      () => setCopyResult('failed'),
    );
  }

  return (
    <div ref={regionRef} tabIndex={-1} role="region" aria-labelledby={titleId} className="temporary-password">
      <p id={titleId} className="temporary-password__title">
        발급한 임시 비밀번호
      </p>
      <p>
        <code className="temporary-password__value">{password}</code>
      </p>
      <p className="warning-note">{MEMBERS_MESSAGES.temporaryPasswordNotice}</p>
      <div className="form-actions">
        {canCopy && (
          <button type="button" className="button button--secondary" onClick={copy}>
            복사
          </button>
        )}
        <button type="button" className="button" onClick={onClose}>
          닫기
        </button>
      </div>
      {copyResult && (
        <p role="status" className="temporary-password__copy">
          {copyResult === 'copied'
            ? MEMBERS_MESSAGES.temporaryPasswordCopied
            : MEMBERS_MESSAGES.temporaryPasswordCopyFailed}
        </p>
      )}
    </div>
  );
}

interface MemberAccountCardProps {
  detail: AdminMemberDetail;
  can: MemberAccountAbilities;
  /** 실패(네트워크·5xx 제외): 권한·대상이 바뀌었을 수 있으므로 상세를 다시 불러온다(403이면 baseQuery가 권한도 다시 받는다). */
  onStale: () => void;
  /** 삭제(204)한 뒤 */
  onDeleted: () => void;
}

/**
 * 계정 관리(R-8·R-9): 활성화·비활성화, 역할 변경, 임시 비밀번호 발급, 삭제(경고색 영역).
 * 비활성화·역할 변경·발급·삭제는 화면 안 확인 단계를 거친다. 열면 확인 버튼에 초점을 두고, 취소하면 원래 버튼으로 돌린다.
 * 실패하면 서버 문구(네트워크·5xx는 재시도 안내)를 role=alert로 보인다.
 */
export function MemberAccountCard({ detail, can, onStale, onDeleted }: MemberAccountCardProps) {
  const dispatch = useAppDispatch();
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const [confirming, setConfirming] = useState<ConfirmKind | null>(null);
  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [alert, setAlert] = useState<string | null>(null);
  const [temporaryPassword, setTemporaryPassword] = useState<string | null>(null);
  const [chosenRole, setChosenRole] = useState<Role | null>(null);
  const [changeStatus] = useChangeMemberStatusMutation();
  const [changeRole] = useChangeMemberRoleMutation();
  const [deleteMember] = useDeleteMemberMutation();
  const statusButtonRef = useRef<HTMLButtonElement>(null);
  const roleButtonRef = useRef<HTMLButtonElement>(null);
  const temporaryButtonRef = useRef<HTMLButtonElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const triggerOf: Record<ConfirmKind, typeof statusButtonRef> = {
    deactivate: statusButtonRef,
    role: roleButtonRef,
    'temporary-password': temporaryButtonRef,
    delete: deleteButtonRef,
  };

  // 역할을 바꾼 뒤 고른 역할이 더는 선택지에 없으면 첫 선택지로 둔다.
  const selectedRole = chosenRole && can.roles.includes(chosenRole) ? chosenRole : (can.roles[0] ?? null);
  const active = detail.status === 'active';

  function open(kind: ConfirmKind) {
    setAlert(null);
    setConfirming(kind);
  }

  function cancel(kind: ConfirmKind) {
    setConfirming(null);
    triggerOf[kind].current?.focus();
  }

  /** 실패 안내. 고칠 수 있는 오류는 서버 문구, 네트워크·5xx는 재시도 안내 */
  function fail(raw: unknown) {
    const error = toApiError(raw);
    if (isTransientError(error)) {
      setAlert(REQUEST_FAILED_MESSAGE);
      return;
    }
    setAlert(error.message);
    setConfirming(null);
    // 권한(403)·대상 상태(404·409)·역할 선택지(400)가 바뀌었을 수 있으므로 상세를 다시 불러온다.
    onStale();
  }

  async function run(kind: BusyKind, request: () => Promise<{ error?: unknown }>, after?: () => void) {
    if (busy) return;
    setAlert(null);
    setBusy(kind);
    const result = await request();
    setBusy(null);
    if (result.error) {
      fail(result.error);
      return;
    }
    setConfirming(null);
    after?.();
  }

  function setStatus(status: 'active' | 'inactive') {
    void run(
      status === 'active' ? 'activate' : 'deactivate',
      () => changeStatus({ memberId: detail.id, body: { status } }),
      () => statusButtonRef.current?.focus(),
    );
  }

  function submitRole() {
    if (!selectedRole) return;
    void run(
      'role',
      () => changeRole({ memberId: detail.id, body: { role: selectedRole } }),
      () => roleButtonRef.current?.focus(),
    );
  }

  async function issueTemporaryPassword() {
    if (busy) return;
    setAlert(null);
    setTemporaryPassword(null);
    setBusy('temporary-password');
    // 응답의 임시 비밀번호가 스토어에 남지 않도록 변이를 추적하지 않는다(track: false). 지역 상태에만 둔다.
    const result = await dispatch(
      membersApi.endpoints.issueTemporaryPassword.initiate(detail.id, { track: false }),
    );
    setBusy(null);
    if (result.error) {
      fail(result.error);
      return;
    }
    setConfirming(null);
    setTemporaryPassword(result.data.temporary_password);
  }

  function closeTemporaryPassword() {
    setTemporaryPassword(null);
    temporaryButtonRef.current?.focus();
  }

  function submitDelete() {
    void run('delete', () => deleteMember(detail.id), onDeleted);
  }

  const releasesZones = detail.role === 'user' && selectedRole !== null && isAdminRole(selectedRole);

  return (
    <section className="card member-account" aria-labelledby={titleId}>
      <h2 id={titleId}>계정 관리</h2>
      {alert && (
        <p role="alert" className="form-alert">
          {alert}
        </p>
      )}

      {can.status && (
        <div className="account-action">
          <h3>계정 상태</h3>
          <p className="account-action__lead">
            {active
              ? '비활성화하면 이 회원은 로그인할 수 없습니다.'
              : '활성화하면 이 회원이 다시 로그인할 수 있습니다.'}
          </p>
          <button
            ref={statusButtonRef}
            type="button"
            className="button button--secondary"
            aria-expanded={active ? confirming === 'deactivate' : undefined}
            disabled={busy !== null}
            onClick={() => (active ? open('deactivate') : setStatus('active'))}
          >
            {active ? '비활성화' : '활성화'}
          </button>
          {confirming === 'deactivate' && (
            <ConfirmPanel
              title="회원 비활성화 확인"
              confirmLabel="비활성화합니다"
              busy={busy === 'deactivate'}
              onConfirm={() => setStatus('inactive')}
              onCancel={() => cancel('deactivate')}
            >
              <p>{MEMBERS_MESSAGES.deactivateConfirm}</p>
            </ConfirmPanel>
          )}
        </div>
      )}

      {can.roles.length > 0 && selectedRole && (
        <div className="account-action">
          <h3>역할 변경</h3>
          <div className="account-action__row">
            <FormSelectField
              id={`${idPrefix}-role`}
              label="새 역할"
              value={selectedRole}
              onChange={(event) => {
                setChosenRole(can.roles.find((role) => role === event.target.value) ?? null);
                setConfirming((current) => (current === 'role' ? null : current));
              }}
            >
              {can.roles.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </FormSelectField>
            <button
              ref={roleButtonRef}
              type="button"
              className="button button--secondary"
              aria-expanded={confirming === 'role'}
              disabled={busy !== null}
              onClick={() => open('role')}
            >
              역할 변경
            </button>
          </div>
          {confirming === 'role' && (
            <ConfirmPanel
              title="역할 변경 확인"
              confirmLabel="역할을 바꿉니다"
              busy={busy === 'role'}
              onConfirm={submitRole}
              onCancel={() => cancel('role')}
            >
              <p>
                역할을 &lsquo;{labelOf(ROLE_LABELS, detail.role)}&rsquo;에서 &lsquo;{ROLE_LABELS[selectedRole]}
                &rsquo;(으)로 바꿉니다. 로그인은 유지되고 다음 요청부터 새 역할의 메뉴·권한이 적용됩니다.
              </p>
              {releasesZones && <p className="warning-note">{MEMBERS_MESSAGES.zonesReleaseNotice}</p>}
            </ConfirmPanel>
          )}
        </div>
      )}

      {can.temporaryPassword && (
        <div className="account-action">
          <h3>임시 비밀번호</h3>
          <p className="account-action__lead">
            비밀번호를 잊은 회원에게 임시 비밀번호를 발급합니다. 로그인 잠금도 풀립니다.
          </p>
          <button
            ref={temporaryButtonRef}
            type="button"
            className="button button--secondary"
            aria-expanded={confirming === 'temporary-password'}
            disabled={busy !== null}
            onClick={() => open('temporary-password')}
          >
            임시 비밀번호 발급
          </button>
          {confirming === 'temporary-password' && (
            <ConfirmPanel
              title="임시 비밀번호 발급 확인"
              confirmLabel="발급합니다"
              busy={busy === 'temporary-password'}
              onConfirm={() => void issueTemporaryPassword()}
              onCancel={() => cancel('temporary-password')}
            >
              <p>{MEMBERS_MESSAGES.temporaryPasswordConfirm}</p>
            </ConfirmPanel>
          )}
          {temporaryPassword && (
            <TemporaryPasswordResult password={temporaryPassword} onClose={closeTemporaryPassword} />
          )}
        </div>
      )}

      {can.delete && (
        <div className="danger-zone">
          <h3>회원 삭제</h3>
          <p className="account-action__lead">되돌릴 수 없는 작업입니다.</p>
          <button
            ref={deleteButtonRef}
            type="button"
            className="button button--danger"
            aria-expanded={confirming === 'delete'}
            disabled={busy !== null}
            onClick={() => open('delete')}
          >
            회원 삭제
          </button>
          {confirming === 'delete' && (
            <ConfirmPanel
              title="회원 삭제 확인"
              confirmLabel="삭제합니다"
              danger
              busy={busy === 'delete'}
              onConfirm={submitDelete}
              onCancel={() => cancel('delete')}
            >
              <p>{MEMBERS_MESSAGES.deleteConfirm}</p>
            </ConfirmPanel>
          )}
        </div>
      )}
    </section>
  );
}
