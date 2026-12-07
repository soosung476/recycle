import type { ReactNode } from 'react';
import { Brand } from './Header';

interface AuthCardLayoutProps {
  /** 카드 최대 너비: login 420px, signup 520px */
  size: 'login' | 'signup';
  /** 관리자 로그인 카드는 위쪽 테두리를 진한 본문색으로 하고 '관리자 전용' 꼬리표를 둔다. */
  variant?: 'default' | 'admin';
  labelledBy: string;
  children: ReactNode;
}

/** 로그인·가입 화면: 위쪽에 하늘색 그라데이션이 깔린 흰 배경 가운데 흰 카드, 카드 위에 로고·서비스명·가상 데이터 배지 */
export function AuthCardLayout({
  size,
  variant = 'default',
  labelledBy,
  children,
}: AuthCardLayoutProps) {
  const cardClass = [
    'auth-card',
    `auth-card--${size}`,
    variant === 'admin' ? 'auth-card--admin' : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="auth-page">
      <header className="auth-page__brand">
        <Brand />
      </header>
      <main className="auth-page__main">
        <section className={cardClass} aria-labelledby={labelledBy}>
          {variant === 'admin' && <p className="auth-card__tag">관리자 전용</p>}
          {children}
        </section>
      </main>
    </div>
  );
}
