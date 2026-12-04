import { useEffect, useState } from 'react';
import { Spinner } from './Spinner';

/** 응답이 이보다 빨리 오면 스피너를 띄우지 않는다(깜빡임 방지). */
export const SPINNER_DELAY_MS = 300;

/**
 * 넘겨주는 스피너가 사라진 뒤에도 시작 시각을 이어 줄 수 있는 시간. 같은 화면 전환에서 곧바로 마운트되는 스피너만
 * 이어 받고, 이보다 늦게 무관하게 마운트되는 스피너는 지연을 처음부터 센다.
 */
export const HAND_OFF_WINDOW_MS = 100;

interface HandOffRecord {
  /** 넘겨주는 스피너의 시작 시각 */
  startedAt: number;
  /** 넘겨주는 스피너가 사라진 시각. 아직 화면에 있으면 null */
  releasedAt: number | null;
}

/**
 * 이어 줄 '넘겨주는 스피너'(지연 로딩 대체 화면의 스피너)의 시작 시각. 없으면 null.
 * Suspense가 화면 코드를 그리는 렌더는 대체 화면이 사라지는 커밋보다 먼저 일어나므로, 그 렌더에서 처음 그려지는
 * 데이터 로딩 스피너가 이 값을 읽는다. 한 번 이어 받으면(그 스피너가 마운트되면) 지워지고, 대체 화면이 사라진 뒤
 * HAND_OFF_WINDOW_MS가 지나면 더 쓰지 않는다.
 */
let handOff: HandOffRecord | null = null;

function now(): number {
  return Date.now();
}

/** 지금 이어 받을 수 있는 기록. 유효 시간이 지났으면 지우고 null이다. */
function availableHandOff(): HandOffRecord | null {
  const record = handOff;
  if (!record) return null;
  // 시계가 거꾸로 간 경우(음수)도 지난 것으로 본다.
  const elapsed = record.releasedAt === null ? 0 : now() - record.releasedAt;
  if (elapsed < 0 || elapsed > HAND_OFF_WINDOW_MS) {
    handOff = null;
    return null;
  }
  return record;
}

interface SpinnerStart {
  startedAt: number;
  /** 이어 받은 기록(마운트되면 지운다). 이어 받지 않았으면 null */
  inherited: HandOffRecord | null;
}

function initialStart(handOffSpinner: boolean): SpinnerStart {
  const at = now();
  if (handOffSpinner) return { startedAt: at, inherited: null };
  const record = availableHandOff();
  return record ? { startedAt: record.startedAt, inherited: record } : { startedAt: at, inherited: null };
}

interface DelayedSpinnerProps {
  label?: string;
  delayMs?: number;
  /**
   * 지연 로딩 대체 화면(Suspense fallback)의 스피너이면 true. 화면 코드가 로드되어 이 스피너가 사라지자마자
   * 화면의 데이터 로딩 스피너가 나타나면, 그 스피너는 이 스피너의 시작 시각을 이어받는다. 그래서 이미 보이던 스피너는
   * 자리표시로 돌아가지 않고 계속 보이며, 아직 보이기 전이면 남은 지연만 기다린다(300ms 지연을 다시 시작하지 않는다).
   * 이어 주기는 그 화면 전환에서 한 번만 쓰인다.
   */
  handOff?: boolean;
}

/**
 * 불러오기가 delayMs보다 오래 걸릴 때만 Spinner(U10)를 보인다.
 * 1분마다 다시 불러오는 화면에서 빠른 응답마다 스피너가 번쩍이지 않게 한다.
 */
export function DelayedSpinner({ label, delayMs = SPINNER_DELAY_MS, handOff: handOffSpinner = false }: DelayedSpinnerProps) {
  const [{ startedAt, inherited }] = useState(() => initialStart(handOffSpinner));
  const [visible, setVisible] = useState(() => now() - startedAt >= delayMs);

  useEffect(() => {
    if (visible) return;
    const remaining = Math.max(0, delayMs - (now() - startedAt));
    const timer = setTimeout(() => setVisible(true), remaining);
    return () => clearTimeout(timer);
  }, [delayMs, startedAt, visible]);

  // 이어 받은 기록은 마운트되면 지운다(1회 소비). 같은 렌더에서 함께 그려진 형제 스피너는 이미 읽었으므로 함께 이어 받는다.
  useEffect(() => {
    if (inherited && handOff === inherited) handOff = null;
  }, [inherited]);

  useEffect(() => {
    if (!handOffSpinner) return;
    const record: HandOffRecord = { startedAt, releasedAt: null };
    handOff = record;
    return () => {
      // 사라진 직후 이어서 마운트되는 스피너를 위해 잠깐(HAND_OFF_WINDOW_MS) 남겨 둔다.
      if (handOff === record) record.releasedAt = now();
    };
  }, [handOffSpinner, startedAt]);

  if (!visible) return <div className="spinner-placeholder" aria-hidden="true" />;
  return <Spinner label={label} />;
}
