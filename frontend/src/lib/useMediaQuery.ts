import { useSyncExternalStore } from 'react';

/** 화면 너비 같은 미디어 조건이 맞는지 돌려준다. matchMedia가 없는 환경(jsdom 테스트)에서는 false다. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window.matchMedia !== 'function') return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    () => false,
  );
}
