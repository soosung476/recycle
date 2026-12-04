import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { isTransientError } from '../../api/errors';
import type { ApiError, AuthSession } from '../../api/types';
import { useAppDispatch, useAppSelector } from '../../app/hooks';
import { ErrorNotice } from '../../components/ErrorNotice';
import { FormAlert } from '../../components/form/FormAlert';
import { FormField } from '../../components/form/FormField';
import {
  clientFormErrors,
  emptyFormErrors,
  REQUEST_FAILED_MESSAGE,
  type FieldErrors,
} from '../../components/form/formErrors';
import { useFormValues } from '../../components/form/useFormValues';
import { AuthCardLayout } from '../../components/layout/AuthCardLayout';
import { SIGNUP_PATH, type Area } from '../../routes/paths';
import { normalizeLoginId, VALIDATION_MESSAGES } from '../account/validation';
import { selectSessionEnd, sessionEndAcknowledged } from './authSlice';
import { completeLogin, login } from './authThunks';
import { LOGIN_NOTICE_MESSAGES, loginNoticeFromState, withoutLoginNotice } from './loginNotice';

/** 계정 존재·상태·영역을 드러내지 않는 공통 문구 */
export const LOGIN_FAILED_MESSAGE = '아이디 또는 비밀번호가 올바르지 않습니다.';
export const LOGIN_LOCK_NOTICE = '같은 아이디로 5회 실패하면 15분 동안 로그인할 수 없습니다.';
export const ADMIN_ONLY_NOTICE = '관리자 계정만 로그인할 수 있습니다.';
export const ADMIN_TEMPORARY_PASSWORD_NOTICE =
  '비밀번호를 잊었다면 상위 관리자에게 임시 비밀번호 발급을 요청해 주세요. 임시 비밀번호로 로그인하면 새 비밀번호를 정해야 합니다.';
/** 로그인은 됐지만 권한·메뉴 조회가 실패했을 때(R-9) */
export const MENU_LOAD_FAILED_MESSAGE = '메뉴 정보를 불러오지 못했습니다.';

type LoginField = 'login_id' | 'password';

function loginFailureMessage(error: ApiError): string {
  // 4xx는 사유와 관계없이 같은 문구를 쓴다. 응답을 못 받았거나 서버 오류면 다시 시도를 안내한다.
  return isTransientError(error) ? REQUEST_FAILED_MESSAGE : LOGIN_FAILED_MESSAGE;
}

/**
 * 로그인 화면(R-4). 사용자(`/login`)와 관리자(`/admin/login`)가 영역별 API를 따로 쓴다.
 * 성공하면 인증 상태가 되고, 로그인 라우트가 첫 화면(임시 비밀번호면 변경 화면)으로 보낸다.
 */
export function LoginPage({ area }: { area: Area }) {
  const dispatch = useAppDispatch();
  const location = useLocation();
  const navigate = useNavigate();
  // 라우터 state로 넘어온 안내는 이 화면을 열 때 한 번만 꺼내 둔다(아래에서 history state를 지운다).
  const [notice] = useState(() => loginNoticeFromState(location.state));
  const sessionEnd = useAppSelector(selectSessionEnd);
  const {
    bind,
    clear,
    errors,
    formRef,
    setErrors,
    setSubmitting,
    submitting,
    values,
  } = useFormValues<LoginField>({ login_id: '', password: '' });
  const [pendingSession, setPendingSession] = useState<AuthSession | null>(null);
  const [retrying, setRetrying] = useState(false);
  const idPrefix = useId();
  const titleId = `${idPrefix}-title`;
  const isAdmin = area === 'admin';

  // 세션 종료 안내는 라우트 가드가 이 화면으로 처음 보낼 때 한 번만 넘긴다. 이 화면에 왔으면 종료 정보를 비워
  // 이후 보호 경로를 다시 열어 돌아와도 안내가 반복되지 않게 한다(이번 화면의 안내는 위에서 꺼내 둔 값으로 유지된다).
  useEffect(() => {
    if (sessionEnd) dispatch(sessionEndAcknowledged());
  }, [dispatch, sessionEnd]);

  // 꺼낸 안내는 history state에서 지워 새로 고침·뒤로/앞으로 가기로 이 기록에 다시 와도 보이지 않게 한다
  // (회원 관리의 useMemberNotice와 같은 방식).
  useEffect(() => {
    if (loginNoticeFromState(location.state) === null) return;
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: withoutLoginNotice(location.state) },
    );
  }, [location, navigate]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || retrying) return;
    setPendingSession(null);

    const loginId = normalizeLoginId(values.login_id);
    const password = values.password;
    const fieldErrors: FieldErrors<LoginField> = {};
    if (loginId === '') fieldErrors.login_id = VALIDATION_MESSAGES.loginIdRequired;
    if (password === '') fieldErrors.password = VALIDATION_MESSAGES.passwordRequired;
    if (Object.keys(fieldErrors).length > 0) {
      clear(['password']);
      setErrors(clientFormErrors(fieldErrors));
      return;
    }

    setErrors(emptyFormErrors());
    setSubmitting(true);
    const outcome = await dispatch(login({ login_id: loginId, password }, area));
    if (outcome.ok) return;
    clear(['password']);
    setSubmitting(false);
    if (outcome.stage === 'permissions') {
      setPendingSession(outcome.session);
      return;
    }
    setErrors({ fields: {}, general: loginFailureMessage(outcome.error) });
  }

  async function handleRetry() {
    if (!pendingSession || retrying) return;
    setRetrying(true);
    const outcome = await dispatch(completeLogin(pendingSession));
    if (outcome.ok) return;
    setRetrying(false);
  }

  return (
    <AuthCardLayout size="login" variant={isAdmin ? 'admin' : 'default'} labelledBy={titleId}>
      <h1 id={titleId}>{isAdmin ? '관리자 로그인' : '로그인'}</h1>
      {isAdmin && <p className="auth-card__lead">{ADMIN_ONLY_NOTICE}</p>}
      {notice && (
        <p role="status" className="form-notice">
          {LOGIN_NOTICE_MESSAGES[notice]}
        </p>
      )}
      {pendingSession ? (
        <ErrorNotice
          message={MENU_LOAD_FAILED_MESSAGE}
          onRetry={() => void handleRetry()}
          retrying={retrying}
        />
      ) : (
        <FormAlert errors={errors} />
      )}
      <form
        ref={formRef}
        className="auth-form"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
        <FormField
          id={`${idPrefix}-login-id`}
          label="아이디"
          autoComplete="username"
          error={errors.fields.login_id}
          {...bind('login_id')}
        />
        <FormField
          id={`${idPrefix}-password`}
          label="비밀번호"
          type="password"
          autoComplete="current-password"
          error={errors.fields.password}
          {...bind('password')}
        />
        <button
          type="submit"
          className="button button--block"
          disabled={submitting || retrying}
        >
          {isAdmin ? '관리자 로그인' : '로그인'}
        </button>
      </form>
      <p className="auth-card__note">{LOGIN_LOCK_NOTICE}</p>
      {isAdmin ? (
        <p className="auth-card__note">{ADMIN_TEMPORARY_PASSWORD_NOTICE}</p>
      ) : (
        <p className="auth-card__links">
          계정이 없으신가요? <Link to={SIGNUP_PATH}>회원 가입</Link>
        </p>
      )}
    </AuthCardLayout>
  );
}
