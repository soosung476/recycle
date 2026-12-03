import { useEffect, useState } from 'react';
import { Spinner } from './Spinner';

/** 응답이 이보다 빨리 오면 스피너를 띄우지 않는다(깜빡임 방지). */
export const SPINNER_DELAY_MS = 300;

interface DelayedSpinnerProps {
  label?: string;
  delayMs?: number;
}

/**
 * 불러오기가 delayMs보다 오래 걸릴 때만 Spinner(U10)를 보인다.
 * 1분마다 다시 불러오는 화면에서 빠른 응답마다 스피너가 번쩍이지 않게 한다.
 */
export function DelayedSpinner({ label, delayMs = SPINNER_DELAY_MS }: DelayedSpinnerProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);

  if (!visible) return <div className="spinner-placeholder" aria-hidden="true" />;
  return <Spinner label={label} />;
}
