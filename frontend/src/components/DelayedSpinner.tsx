import { useEffect, useState } from 'react';
import { Spinner } from './Spinner';

/** 응답이 이보다 빨리 오면 스피너를 띄우지 않는다(깜빡임 방지). */
export const SPINNER_DELAY_MS = 300;

/**
 * 지금 화면에 있는 '넘겨주는 스피너'(지연 로딩 대체 화면의 스피너)의 시작 시각. 없으면 null.
 * Suspense가 화면 코드를 그리는 렌더는 대체 화면이 사라지는 커밋보다 먼저 일어나므로, 그 렌더에서 처음 그려지는
 * 데이터 로딩 스피너만 이 값을 읽는다. 커밋 뒤(대체 화면 정리 뒤)에 나타나는 스피너는 이어받지 않는다.
 */
let handOffStartedAt: number | null = null;

function now(): number {
  return Date.now();
}

function initialStartedAt(handOff: boolean): number {
  const at = now();
  return handOff ? at : (handOffStartedAt ?? at);
}

interface DelayedSpinnerProps {
  label?: string;
  delayMs?: number;
  /**
   * 지연 로딩 대체 화면(Suspense fallback)의 스피너이면 true. 화면 코드가 로드되어 이 스피너가 사라지자마자
   * 화면의 데이터 로딩 스피너가 나타나면, 그 스피너는 이 스피너의 시작 시각을 이어받는다. 그래서 이미 보이던 스피너는
   * 자리표시로 돌아가지 않고 계속 보이며, 아직 보이기 전이면 남은 지연만 기다린다(300ms 지연을 다시 시작하지 않는다).
   */
  handOff?: boolean;
}

/**
 * 불러오기가 delayMs보다 오래 걸릴 때만 Spinner(U10)를 보인다.
 * 1분마다 다시 불러오는 화면에서 빠른 응답마다 스피너가 번쩍이지 않게 한다.
 */
export function DelayedSpinner({ label, delayMs = SPINNER_DELAY_MS, handOff = false }: DelayedSpinnerProps) {
  const [startedAt] = useState(() => initialStartedAt(handOff));
  const [visible, setVisible] = useState(() => now() - startedAt >= delayMs);

  useEffect(() => {
    if (visible) return;
    const remaining = Math.max(0, delayMs - (now() - startedAt));
    const timer = setTimeout(() => setVisible(true), remaining);
    return () => clearTimeout(timer);
  }, [delayMs, startedAt, visible]);

  useEffect(() => {
    if (!handOff) return;
    handOffStartedAt = startedAt;
    return () => {
      if (handOffStartedAt === startedAt) handOffStartedAt = null;
    };
  }, [handOff, startedAt]);

  if (!visible) return <div className="spinner-placeholder" aria-hidden="true" />;
  return <Spinner label={label} />;
}
