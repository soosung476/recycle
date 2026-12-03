import { useId, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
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
import { AuthCardLayout } from '../../components/layout/AuthCardLayout';
import { USER_LOGIN_PATH } from '../../routes/paths';
import { loginRouteState } from '../auth/loginNotice';
import { validateSignup, type SignupField } from './validation';

const SIGNUP_FIELDS: readonly SignupField[] = [
  'login_id',
  'display_name',
  'email',
  'phone',
  'password',
  'password_confirm',
];
const SECRET_FIELDS: readonly SignupField[] = ['password', 'password_confirm'];

const SIGNUP_HINTS = {
  login_id: '영문·숫자·밑줄(_)·하이픈(-) 4~20자입니다. 대문자는 소문자로 저장되며 가입 뒤에는 바꿀 수 없습니다.',
  display_name: '화면에 표시할 이름입니다. 50자 이하입니다.',
  email: '예: name@example.com. 영문 소문자로 저장하며, 다른 계정이 쓰는 이메일은 쓸 수 없습니다.',
  phone: '숫자 10~11자리입니다. 하이픈(-)을 넣어도 되고, 비워 두어도 됩니다.',
  password: '12~128자입니다. 문자 조합은 자유이며 공백도 그대로 씁니다.',
  password_confirm: '비밀번호를 한 번 더 입력해 주세요.',
} as const;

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
      clear(SECRET_FIELDS);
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
    clear(SECRET_FIELDS);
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
        <FormField
          id={fieldId('login_id')}
          label="아이디"
          requirement="required"
          hint={SIGNUP_HINTS.login_id}
          error={fields.login_id}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          {...bind('login_id')}
        />
        <FormField
          id={fieldId('display_name')}
          label="표시 이름"
          requirement="required"
          hint={SIGNUP_HINTS.display_name}
          error={fields.display_name}
          autoComplete="nickname"
          {...bind('display_name')}
        />
        <FormField
          id={fieldId('email')}
          label="이메일"
          requirement="required"
          hint={SIGNUP_HINTS.email}
          error={fields.email}
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          {...bind('email')}
        />
        <FormField
          id={fieldId('phone')}
          label="휴대전화"
          requirement="optional"
          hint={SIGNUP_HINTS.phone}
          error={fields.phone}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          {...bind('phone')}
        />
        <FormField
          id={fieldId('password')}
          label="비밀번호"
          requirement="required"
          hint={SIGNUP_HINTS.password}
          error={fields.password}
          type="password"
          autoComplete="new-password"
          {...bind('password')}
        />
        <FormField
          id={fieldId('password_confirm')}
          label="비밀번호 확인"
          requirement="required"
          hint={SIGNUP_HINTS.password_confirm}
          error={fields.password_confirm}
          type="password"
          autoComplete="new-password"
          {...bind('password_confirm')}
        />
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
