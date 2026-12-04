/** 차트 색(R-11). 색만으로 의미를 전달하지 않도록 값·기준은 글자로도 함께 표시한다. */
export const CHART_COLORS = {
  /** 기본 초록(막대·꺾은선) */
  primary: '#15803D',
  /** 경고(경보 기준선, 점선) */
  warning: '#B45309',
  text: '#14532D',
  /** 보조색(축). global.css의 `--color-muted`와 같은 값이다(SVG 속성에는 CSS 변수를 쓰지 않는다). */
  axis: '#3F6B4F',
  grid: '#DCFCE7',
  cursor: '#F0FDF4',
} as const;

/** 경보 기준선 점선 모양 */
export const THRESHOLD_DASH = '6 4';
