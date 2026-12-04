import { useAppDispatch, useAppSelector } from '../../app/hooks';
import eduLogo from '../../assets/edu-logo.png';
import { selectCurrentUser, selectIsLoggingOut } from '../../features/auth/authSlice';
import { logout } from '../../features/auth/authThunks';

export const SERVICE_NAME = '재활용 수거함 수거 우선순위';

/** 로고 + 서비스 이름 + 가상 데이터 배지(S7). 로그인 화면과 공통 헤더에서 함께 쓴다. */
export function Brand() {
  return (
    <div className="brand">
      <img className="brand__logo" src={eduLogo} alt="EDU" />
      <span className="brand__name">{SERVICE_NAME}</span>
      <span className="brand__badge">가상 데이터</span>
    </div>
  );
}

export function Header() {
  const dispatch = useAppDispatch();
  const user = useAppSelector(selectCurrentUser);
  const loggingOut = useAppSelector(selectIsLoggingOut);

  return (
    <header className="app-header">
      <Brand />
      {user && (
        <div className="app-header__user">
          <span className="app-header__name">{user.display_name}</span>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => void dispatch(logout())}
            disabled={loggingOut}
          >
            로그아웃
          </button>
        </div>
      )}
    </header>
  );
}
