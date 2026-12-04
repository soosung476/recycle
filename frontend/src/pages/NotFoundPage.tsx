import { Link } from 'react-router';
import { Brand } from '../components/layout/Header';

/** 정의되지 않은 경로(404) 화면 */
export function NotFoundPage({ standalone = false }: { standalone?: boolean }) {
  const content = (
    <section className="page page--message" aria-labelledby="not-found-title">
      <h1 id="not-found-title">페이지를 찾을 수 없습니다</h1>
      <p>주소가 올바른지 확인해 주세요. (404)</p>
      <p>
        <Link to="/">첫 화면으로 이동</Link>
      </p>
    </section>
  );

  if (!standalone) return content;
  return (
    <div className="standalone">
      <header className="app-header">
        <Brand />
      </header>
      <main className="standalone__main">{content}</main>
    </div>
  );
}
