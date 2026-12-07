import type { ReactNode } from 'react';

/**
 * 수거함 유형 아이콘(U8). Tabler Icons 3.55.0(MIT, https://tabler.io/icons)의 outline 아이콘
 * `milk`(종이팩)·`bottle`(투명페트병) 경로를 그대로 옮겼다. 라이선스 전문은 frontend/THIRD_PARTY_NOTICES.md.
 */
const BIN_TYPE_ICON_PATHS: Readonly<Record<string, ReactNode>> = {
  종이팩: (
    <>
      <path d="M8 6h8v-2a1 1 0 0 0 -1 -1h-6a1 1 0 0 0 -1 1v2" />
      <path d="M16 6l1.094 1.759a6 6 0 0 1 .906 3.17v8.071a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2v-8.071a6 6 0 0 1 .906 -3.17l1.094 -1.759" />
      <path d="M10 16a2 2 0 1 0 4 0a2 2 0 1 0 -4 0" />
      <path d="M10 10h4" />
    </>
  ),
  투명페트병: (
    <>
      <path d="M10 5h4v-2a1 1 0 0 0 -1 -1h-2a1 1 0 0 0 -1 1v2" />
      <path d="M14 3.5c0 1.626 .507 3.212 1.45 4.537l.05 .07a8.093 8.093 0 0 1 1.5 4.694v6.199a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2 -2v-6.2c0 -1.682 .524 -3.322 1.5 -4.693l.05 -.07a7.823 7.823 0 0 0 1.45 -4.537" />
      <path d="M7 14.803a2.4 2.4 0 0 0 1 -.803a2.4 2.4 0 0 1 2 -1a2.4 2.4 0 0 1 2 1a2.4 2.4 0 0 0 2 1a2.4 2.4 0 0 0 2 -1a2.4 2.4 0 0 1 1 -.805" />
    </>
  ),
};

/** 수거함 유형 이름 앞에 유형 아이콘을 붙인다. 아이콘은 장식이라 읽지 않고(이름이 같은 정보), 아이콘이 없는 유형은 이름만 보인다. */
export function BinTypeLabel({ type }: { type: string }) {
  const paths = BIN_TYPE_ICON_PATHS[type];
  return (
    <span className="bin-type">
      {paths && (
        <svg
          className="bin-type__icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
          data-bin-type-icon={type}
        >
          {paths}
        </svg>
      )}
      {type}
    </span>
  );
}
