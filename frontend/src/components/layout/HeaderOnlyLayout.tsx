import type { ReactNode } from 'react';
import { Header } from './Header';

/** 사이드바 없이 공통 헤더(로고·서비스명·가상 데이터 배지·사용자 이름·로그아웃)만 두는 레이아웃 */
export function HeaderOnlyLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        본문 바로가기
      </a>
      <Header />
      <main id="main-content" className="app-main app-main--centered" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
