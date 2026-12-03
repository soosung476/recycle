import { useId, type FormEvent } from 'react';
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
import { endSessionAfterTemporaryPassword } from '../auth/authThunks';
import { validateTemporaryPasswordChange, type TemporaryPasswordField } from './validation';

export const TEMPORARY_PASSWORD_WARNING =
  '임시 비밀번호로 로그인했습니다. 새 비밀번호를 설정해야 다른 화면을 쓸 수 있습니다.';

const TEMPORARY_PASSWORD_FIELDS: readonly TemporaryPasswordField[] = [
  'new_password',
  'new_password_confirm',
];

/**
 * 임시 비밀번호 강제 변경(R-8, A15). 204이면 세션을 끝내고(로그아웃 API 실패는 무시)
 * 라우트 가드가 역할에 맞는 로그인 화면으로 보내 '새 비밀번호로 다시 로그인' 안내를 보인다.
 */
export function TemporaryPasswordPage() {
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
  } = useFormValues<TemporaryPasswordField>({
    new_password: '',
    new_password_confirm: '',
  });
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldId = (field: TemporaryPasswordField) => `${idPrefix}-${field}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const validation = validateTemporaryPasswordChange(values);
    clear(TEMPORARY_PASSWORD_FIELDS);
    if (!validation.ok) {
      setErrors(clientFormErrors(validation.errors));
      return;
    }

    setErrors(emptyFormErrors());
    setSubmitting(true);
    const result = await dispatch(
      api.endpoints.changeTemporaryPassword.initiate(validation.value, { track: false }),
    );
    if (!result.error) {
      await dispatch(endSessionAfterTemporaryPassword());
      return;
    }
    setSubmitting(false);
    setErrors(serverFormErrors(toApiError(result.error), TEMPORARY_PASSWORD_FIELDS));
  }

  const { fields } = errors;

  return (
    <section className="card card--temporary-password" aria-labelledby={titleId}>
      <h1 id={titleId}>새 비밀번호 설정</h1>
      <p className="warning-note">{TEMPORARY_PASSWORD_WARNING}</p>
      <FormAlert errors={errors} />
      <form
        ref={formRef}
        className="page-form"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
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
        <button type="submit" className="button button--block" disabled={submitting}>
          저장하고 다시 로그인
        </button>
      </form>
    </section>
  );
}
