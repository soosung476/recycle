import { useId, useState, type FormEvent } from 'react';
import { toApiError } from '../../api/errors';
import type { AdminMemberDetail } from '../../api/types';
import { FormAlert } from '../../components/form/FormAlert';
import { clientFormErrors, emptyFormErrors, serverFormErrors } from '../../components/form/formErrors';
import { useFormValues } from '../../components/form/useFormValues';
import { PROFILE_FIELDS } from '../account/accountFields';
import { ProfileFormFields } from '../account/AccountFormFields';
import { validateProfileUpdate, type ProfileField, type ProfileInput } from '../account/validation';
import { useUpdateMemberMutation } from './membersApi';
import { MEMBERS_MESSAGES } from './membersMessages';

function toFormValues(detail: Pick<AdminMemberDetail, 'display_name' | 'email' | 'phone'>): ProfileInput {
  return { display_name: detail.display_name, email: detail.email, phone: detail.phone ?? '' };
}

interface MemberEditCardProps {
  detail: AdminMemberDetail;
  /** 403·404: 권한·대상이 바뀌었을 수 있으므로 상세를 다시 불러온다. */
  onStale: () => void;
}

/**
 * 정보 수정(R-7): 표시 이름·이메일·휴대전화. 내 정보 수정(S2)과 같은 규칙으로 검증하고 PATCH로 보낸다
 * (휴대전화를 비우면 null로 삭제). 입력값은 이 카드가 처음 열릴 때의 값으로 시작하고, 상세가 백그라운드에서
 * 다시 불려도 덮어쓰지 않는다. 저장하면 응답 값으로 입력값을 바꾸고, 취소하면 지금 상세 값으로 되돌린다.
 */
export function MemberEditCard({ detail, onStale }: MemberEditCardProps) {
  const { bind, errors, formRef, setErrors, setValues, values } = useFormValues<ProfileField>(
    toFormValues(detail),
  );
  const [updateMember, { isLoading: saving }] = useUpdateMemberMutation();
  const [saved, setSaved] = useState(false);
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldId = (field: ProfileField) => `${idPrefix}-${field}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaved(false);
    const validation = validateProfileUpdate(values);
    if (!validation.ok) {
      setErrors(clientFormErrors(validation.errors));
      return;
    }
    setErrors(emptyFormErrors());
    const result = await updateMember({ memberId: detail.id, body: validation.value });
    if (result.data) {
      setValues(toFormValues(result.data));
      setSaved(true);
      return;
    }
    const error = toApiError(result.error);
    setErrors(serverFormErrors(error, PROFILE_FIELDS));
    if (error.status === 403 || error.status === 404) onStale();
  }

  function handleCancel() {
    setValues(toFormValues(detail));
    setErrors(emptyFormErrors());
    setSaved(false);
  }

  return (
    <section className="card" aria-labelledby={titleId}>
      <h2 id={titleId}>정보 수정</h2>
      {saved && (
        <p role="status" className="form-success">
          {MEMBERS_MESSAGES.profileSaved}
        </p>
      )}
      <FormAlert errors={errors} />
      <form ref={formRef} className="page-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
        <ProfileFormFields fieldId={fieldId} bind={bind} errors={errors.fields} subject="other" />
        <div className="form-actions">
          <button type="submit" className="button" disabled={saving}>
            저장
          </button>
          <button type="button" className="button button--secondary" onClick={handleCancel} disabled={saving}>
            취소
          </button>
        </div>
      </form>
    </section>
  );
}
