import { useId, useState, type FormEvent } from 'react';
import type { ApiError } from '../../api/types';
import { useAppDispatch } from '../../app/hooks';
import { Brand } from '../../components/layout/Header';
import type { Area } from '../../routes/paths';
import { login } from './authThunks';

/** 계정 존재·상태를 드러내지 않는 공통 문구 */
export const LOGIN_FAILED_MESSAGE = '아이디 또는 비밀번호가 올바르지 않습니다.';
export const LOGIN_UNAVAILABLE_MESSAGE = '로그인하지 못했습니다. 잠시 후 다시 시도해 주세요.';

function failureMessage(error: ApiError): string {
  // 4xx는 사유와 관계없이 같은 문구를 쓴다. 응답을 못 받았거나 서버 오류면 다시 시도를 안내한다.
  return error.status >= 400 && error.status < 500
    ? LOGIN_FAILED_MESSAGE
    : LOGIN_UNAVAILABLE_MESSAGE;
}

/**
 * 최소 로그인 화면(R-9). 상세 입력 검증·문구·잠금 안내는 S2에서 한다.
 * 성공하면 인증 상태가 되고, 로그인 라우트가 역할별 첫 화면으로 보낸다.
 */
export function LoginPage({ area }: { area: Area }) {
  const dispatch = useAppDispatch();
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idPrefix = useId();
  const title = area === 'admin' ? '관리자 로그인' : '로그인';

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const outcome = await dispatch(login({ login_id: loginId, password }));
    if (outcome.ok) return;
    setPassword('');
    setError(failureMessage(outcome.error));
    setSubmitting(false);
  }

  return (
    <div className="standalone">
      <header className="app-header">
        <Brand />
      </header>
      <main className="standalone__main">
        <section className="login-card" aria-labelledby={`${idPrefix}-title`}>
          <h1 id={`${idPrefix}-title`}>{title}</h1>
          <form className="login-form" onSubmit={(event) => void handleSubmit(event)} noValidate>
            <div className="form-field">
              <label htmlFor={`${idPrefix}-login-id`}>아이디</label>
              <input
                id={`${idPrefix}-login-id`}
                name="login_id"
                autoComplete="username"
                value={loginId}
                onChange={(event) => setLoginId(event.target.value)}
              />
            </div>
            <div className="form-field">
              <label htmlFor={`${idPrefix}-password`}>비밀번호</label>
              <input
                id={`${idPrefix}-password`}
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
            <button type="submit" className="button" disabled={submitting}>
              로그인
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
