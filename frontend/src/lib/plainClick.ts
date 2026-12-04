import type { MouseEvent } from 'react';

/**
 * 새 탭·새 창으로 여는 클릭(Ctrl·Cmd·Shift·Alt·가운데 버튼)이 아닌 일반 클릭인지.
 * 목록 링크는 일반 클릭으로 이 탭에서 상세로 갈 때만 목록 복원 정보를 남긴다.
 */
export function isPlainClick(event: MouseEvent<HTMLElement>): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.altKey
  );
}
