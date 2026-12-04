import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
 * 이어 줄 '넘겨주는 스피너'(지연 로딩 대체 화면의 스피너)의 기록. 없으면 null.
 * 넘겨주는 스피너가 언마운트된 뒤(releasedAt 기록 뒤 HAND_OFF_WINDOW_MS 안)에 마운트되는 스피너만 이어 받는다.
 * 넘겨주는 스피너가 아직 화면에 있는 동안 마운트되는 스피너는 무관한 스피너로 보고 이어 받지 않는다(기록도 그대로 둔다).
 * 한 번 이어 받으면(그 스피너가 마운트되면) 지워진다.
 */
let handOff: HandOffRecord | null = null;

function now(): number {
  return Date.now();
}

/** 유효 시간 안에 있는 기록. 사라진 뒤 유효 시간이 지났으면(시계가 거꾸로 간 경우 포함) 지우고 null이다. */
function availableHandOff(): HandOffRecord | null {
  const record = handOff;
  if (!record || record.releasedAt === null) return record;
  const elapsed = now() - record.releasedAt;
  if (elapsed < 0 || elapsed > HAND_OFF_WINDOW_MS) {
    handOff = null;
    return null;
  }
  return record;
}

/** 이 기록을 지금(마운트 시점) 이어 받을 수 있는지: 넘겨주는 스피너가 이미 사라졌고 유효 시간 안이다. */
function releasedWithinWindow(record: HandOffRecord): boolean {
  if (record.releasedAt === null) return false;
  const elapsed = now() - record.releasedAt;
  return elapsed >= 0 && elapsed <= HAND_OFF_WINDOW_MS;
}

interface SpinnerState {
  startedAt: number;
  /** 렌더할 때 읽은 이어 받을 후보 기록. 마운트할 때 확정하거나 버린다. 후보가 없으면 null */
  candidate: HandOffRecord | null;
  visible: boolean;
}

function initialState(handOffSpinner: boolean, delayMs: number): SpinnerState {
  const at = now();
  if (handOffSpinner) return { startedAt: at, candidate: null, visible: delayMs <= 0 };
  // Suspense가 화면 코드를 그리는 렌더는 대체 화면이 사라지는 커밋보다 먼저 일어나므로, 렌더 때는 아직 화면에 있는
  // 넘겨주는 스피너의 기록도 후보로 읽어 둔다(이어 받게 되면 첫 그림부터 스피너가 계속 보이게).
  const record = availableHandOff();
  const startedAt = record ? record.startedAt : at;
  return { startedAt, candidate: record, visible: at - startedAt >= delayMs };
}

interface DelayedSpinnerProps {
  label?: string;
  delayMs?: number;
  /**
   * 지연 로딩 대체 화면(Suspense fallback)의 스피너이면 true. 화면 코드가 로드되어 이 스피너가 사라지자마자
   * 화면의 데이터 로딩 스피너가 나타나면, 그 스피너는 이 스피너의 시작 시각을 이어받는다. 그래서 이미 보이던 스피너는
   * 자리표시로 돌아가지 않고 계속 보이며, 아직 보이기 전이면 남은 지연만 기다린다(300ms 지연을 다시 시작하지 않는다).
   * 이어 주기는 이 스피너가 사라진 뒤 마운트되는 스피너에게만, 그 화면 전환에서 한 번만 쓰인다.
   */
  handOff?: boolean;
}

/**
 * 불러오기가 delayMs보다 오래 걸릴 때만 Spinner(U10)를 보인다.
 * 1분마다 다시 불러오는 화면에서 빠른 응답마다 스피너가 번쩍이지 않게 한다.
 */
export function DelayedSpinner({ label, delayMs = SPINNER_DELAY_MS, handOff: handOffSpinner = false }: DelayedSpinnerProps) {
  const [state, setState] = useState(() => initialState(handOffSpinner, delayMs));
  const { startedAt, candidate, visible } = state;
  // 후보는 처음 마운트할 때 한 번만 확정한다(그 뒤 다시 판정하지 않는다).
  const candidateSettled = useRef(false);

  // 마운트할 때 후보를 확정한다. 같은 커밋에서 사라지는 넘겨주는 스피너의 레이아웃 효과 정리(releasedAt 기록)는 변경
  // 단계에서 이 레이아웃 효과보다 먼저 돌므로, Suspense 대체 화면 → 화면 전환에서는 여기서 이미 releasedAt이 있다.
  // 넘겨주는 스피너가 아직 화면에 있으면(무관한 스피너) 이어 받지 않고 마운트한 지금부터 지연을 센다.
  useLayoutEffect(() => {
    if (!candidate || candidateSettled.current) return;
    candidateSettled.current = true;
    if (releasedWithinWindow(candidate)) {
      // 1회 소비. 같은 렌더에서 함께 그려진 형제 스피너는 이미 같은 후보를 읽었으므로 함께 이어 받는다.
      if (handOff === candidate) handOff = null;
      return;
    }
    // 넘겨주는 스피너가 사라졌는지는 마운트(커밋)해야 알 수 있으므로, 렌더 때 이어 받는다고 가정한 값을 화면에 그리기
    // 전에(레이아웃 효과) 한 번 바로잡는다. 후보를 버리는 경우에만 한 번 일어난다.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 커밋 뒤에야 알 수 있는 값으로 그리기 전에 바로잡는다(위 설명)
    setState({ startedAt: now(), candidate: null, visible: delayMs <= 0 });
  }, [candidate, delayMs]);

  useEffect(() => {
    if (visible) return;
    const remaining = Math.max(0, delayMs - (now() - startedAt));
    const timer = setTimeout(() => setState((current) => ({ ...current, visible: true })), remaining);
    return () => clearTimeout(timer);
  }, [delayMs, startedAt, visible]);

  // 레이아웃 효과로 두어, 사라질 때의 기록(releasedAt)이 같은 커밋에서 마운트되는 스피너의 확정보다 먼저 남게 한다.
  useLayoutEffect(() => {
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
