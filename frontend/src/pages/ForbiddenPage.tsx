import { Link } from 'react-router';
import { useAppSelector } from '../app/hooks';
import { selectCurrentUser } from '../features/auth/authSlice';
import { homePathFor, USER_HOME_PATH } from '../routes/paths';

/** '권한 없음'(403) 화면(G4·K11) */
export function ForbiddenPage() {
  const user = useAppSelector(selectCurrentUser);
  const homePath = user ? homePathFor(user.role) : USER_HOME_PATH;

  return (
    <section className="page page--message" aria-labelledby="forbidden-title">
      <h1 id="forbidden-title">권한 없음</h1>
      <p>이 화면을 볼 권한이 없습니다. (403)</p>
      <p>
        <Link to={homePath}>첫 화면으로 이동</Link>
      </p>
    </section>
  );
}
