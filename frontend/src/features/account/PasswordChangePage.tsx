import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api } from '../../api/api';
import { toApiError } from '../../api/errors';
import { useAppDispatch } from '../../app/hooks';
import { FormAlert } from '../../components/form/FormAlert';
import { FormField } from '../../components/form/FormField';
import {
  clientFormErrors,
  emptyFormErrors,
  serverFormErrors,
} from '../../components/form/formErrors';
import { useFormValues } from '../../components/form/useFormValues';
import { profilePathFor, type Area } from '../../routes/paths';
import { validatePasswordChange, type PasswordChangeField } from './validation';

export const PASSWORD_CHANGED_MESSAGE =
  '비밀번호를 변경했습니다. 지금 로그인과 다른 기기의 로그인은 그대로 유지됩니다.';

const PASSWORD_FIELDS: readonly PasswordChangeField[] = [
  'current_password',
  'new_password',
  'new_password_confirm',
];

/**
 * 비밀번호 변경(R-7). `/me/password`와 `/admin/me/password`가 같은 컴포넌트를 쓴다.
 * 성공해도 로그아웃하지 않는다(A12). 제출하면 성공·실패와 관계없이 세 칸을 모두 비운다.
 * 비밀번호가 스토어에 남지 않도록 mutation을 추적하지 않는다(track: false).
 */
export function PasswordChangePage({ area }: { area: Area }) {
  const dispatch = useAppDispatch();
  const {
    bind,
    clear,
    errors,
    formRef,
    setErrors,
    setSubmitting,
    submitting,
    values,
  } = useFormValues<PasswordChangeField>({
    current_password: '',
    new_password: '',
    new_password_confirm: '',
  });
  const [changed, setChanged] = useState(false);
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldId = (field: PasswordChangeField) => `${idPrefix}-${field}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setChanged(false);
    const validation = validatePasswordChange(values);
    clear(PASSWORD_FIELDS);
    if (!validation.ok) {
      setErrors(clientFormErrors(validation.errors));
      return;
    }

    setErrors(emptyFormErrors());
    setSubmitting(true);
    const result = await dispatch(
      api.endpoints.changePassword.initiate(validation.value, { track: false }),
    );
    setSubmitting(false);
    if (!result.error) {
      setChanged(true);
      return;
    }
    setErrors(serverFormErrors(toApiError(result.error), PASSWORD_FIELDS));
  }

  const { fields } = errors;

  return (
    <section className="page page--account" aria-labelledby={titleId}>
      <h1 id={titleId}>비밀번호 변경</h1>
      <div className="card">
        {changed && (
          <p role="status" className="form-success">
            {PASSWORD_CHANGED_MESSAGE}
          </p>
        )}
        <FormAlert errors={errors} />
        <form
          ref={formRef}
          className="page-form"
          onSubmit={(event) => void handleSubmit(event)}
          noValidate
        >
          <FormField
            id={fieldId('current_password')}
            label="현재 비밀번호"
            requirement="required"
            error={fields.current_password}
            type="password"
            autoComplete="current-password"
            {...bind('current_password')}
          />
          <FormField
            id={fieldId('new_password')}
            label="새 비밀번호"
            requirement="required"
            hint="12~128자입니다. 문자 조합은 자유이며 공백도 그대로 씁니다."
            error={fields.new_password}
            type="password"
            autoComplete="new-password"
            {...bind('new_password')}
          />
          <FormField
            id={fieldId('new_password_confirm')}
            label="새 비밀번호 확인"
            requirement="required"
            hint="새 비밀번호를 한 번 더 입력해 주세요."
            error={fields.new_password_confirm}
            type="password"
            autoComplete="new-password"
            {...bind('new_password_confirm')}
          />
          <div className="form-actions">
            <button type="submit" className="button" disabled={submitting}>
              변경
            </button>
            <Link className="button button--secondary" to={profilePathFor(area)}>
              취소
            </Link>
          </div>
        </form>
      </div>
    </section>
  );
}
