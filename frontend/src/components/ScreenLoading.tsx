import { useId } from 'react';
import { DelayedSpinner } from './DelayedSpinner';

/**
 * 지연 로딩하는 화면 코드를 받는 동안의 자리(Suspense fallback): 제목은 바로 보이고, 오래 걸리면 스피너를 보인다.
 * 수거함(S4)·회원 관리(S5) 화면이 함께 쓴다.
 */
export function ScreenLoading({ title, label }: { title: string; label: string }) {
  const titleId = useId();
  return (
    <section className="page page--dashboard" aria-labelledby={titleId}>
      <div className="dashboard-header">
        <h1 id={titleId}>{title}</h1>
      </div>
      <DelayedSpinner label={label} handOff />
    </section>
  );
}
