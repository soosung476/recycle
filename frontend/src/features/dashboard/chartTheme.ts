import type { CSSProperties } from 'react';

/**
 * 차트 색(R-11). Expo 단색 팔레트를 따른다: 계열은 잉크 한 색, 축·격자는 물러나는 회색, 경보 기준만 경고색.
 * 색만으로 의미를 전달하지 않도록 값·기준은 글자로도 함께 표시한다.
 * SVG 속성에는 CSS 변수를 쓰지 않으므로 global.css 토큰과 같은 값을 여기 둔다.
 */
export const CHART_COLORS = {
  /** 계열(막대·꺾은선): 잉크(`--color-text`) */
  primary: '#171717',
  /** 경고(경보 기준선, 점선): `--color-warning` */
  warning: '#B45309',
  /** 값·범주 글자: `--color-text` */
  text: '#171717',
  /** 축 눈금 글자. global.css의 `--color-muted`와 같은 값이다. */
  axis: '#60646C',
  /** 축 선: `--color-border` */
  axisLine: '#DCDEE0',
  /** 격자: `--color-hairline` */
  grid: '#F0F0F3',
  /** 마우스를 올린 막대 뒤 띠: `--color-hairline-soft` */
  cursor: '#F5F5F7',
  /** 강조 점 테두리(바탕과 같은 흰색): `--color-surface` */
  surface: '#FFFFFF',
} as const;

/** 경보 기준선 점선 모양 */
export const THRESHOLD_DASH = '6 4';

/** 막대 두께(px). 행 높이 32px 안에서 가늘게 두어 잉크 막대가 무겁지 않게 한다. */
export const BAR_THICKNESS = 16;

/** 막대 끝(값 쪽)만 4px 둥글게: 가로 막대는 [왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래] */
export const HORIZONTAL_BAR_RADIUS: [number, number, number, number] = [0, 4, 4, 0];

/** 툴팁 상자: 카드와 같은 테두리·모서리·옅은 그림자 */
export const TOOLTIP_CONTENT_STYLE: CSSProperties = {
  border: `1px solid ${CHART_COLORS.axisLine}`,
  borderRadius: 8,
  boxShadow: '0 4px 12px rgb(0 0 0 / 0.04)',
  color: CHART_COLORS.text,
  fontSize: 13,
};
