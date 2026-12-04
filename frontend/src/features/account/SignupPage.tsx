import { useId, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api/api';
import { toApiError } from '../../api/errors';
import { useAppDispatch } from '../../app/hooks';
import { FormAlert } from '../../components/form/FormAlert';
import {
  clientFormErrors,
  emptyFormErrors,
  serverFormErrors,
} from '../../components/form/formErrors';
import { useFormValues } from '../../components/form/useFormValues';
import { AuthCardLayout } from '../../components/layout/AuthCardLayout';
import { USER_LOGIN_PATH } from '../../routes/paths';
import { loginRouteState } from '../auth/loginNotice';
import { SIGNUP_FIELDS, SIGNUP_SECRET_FIELDS } from './accountFields';
import { SignupFormFields } from './AccountFormFields';
import { validateSignup, type SignupField } from './validation';

/**
 * 회원 가입(R-5). 미인증 사용자 전용이며 성공하면 로그인 화면으로 가서 가입 완료 안내를 보인다.
 * 비밀번호가 스토어에 남지 않도록 mutation을 추적하지 않는다(track: false).
 */
export function SignupPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const {
    bind,
    clear,
    errors,
    formRef,
    setErrors,
    setSubmitting,
    submitting,
    values,
  } = useFormValues<SignupField>({
    login_id: '',
    display_name: '',
    email: '',
    phone: '',
    password: '',
    password_confirm: '',
  });
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const fieldId = (field: SignupField) => `${idPrefix}-${field}`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const validation = validateSignup(values);
    if (!validation.ok) {
      clear(SIGNUP_SECRET_FIELDS);
      setErrors(clientFormErrors(validation.errors));
      return;
    }

    setErrors(emptyFormErrors());
    setSubmitting(true);
    const result = await dispatch(api.endpoints.signup.initiate(validation.value, { track: false }));
    if (!result.error) {
      navigate(USER_LOGIN_PATH, { state: loginRouteState('signup-complete') });
      return;
    }
    clear(SIGNUP_SECRET_FIELDS);
    setSubmitting(false);
    setErrors(serverFormErrors(toApiError(result.error), SIGNUP_FIELDS));
  }

  const { fields } = errors;

  return (
    <AuthCardLayout size="signup" labelledBy={titleId}>
      <h1 id={titleId}>회원 가입</h1>
      <FormAlert errors={errors} />
      <form
        ref={formRef}
        className="auth-form"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
        <SignupFormFields fieldId={fieldId} bind={bind} errors={fields} />
        <button type="submit" className="button button--block" disabled={submitting}>
          가입하기
        </button>
      </form>
      <p className="auth-card__links">
        이미 계정이 있으신가요? <Link to={USER_LOGIN_PATH}>로그인</Link>
      </p>
    </AuthCardLayout>
  );
}
