/** neutral: 상태가 아니라 속성(예: 메뉴 '고정')을 알리는 회색 배지 */
export type StatusTone = 'normal' | 'warning' | 'unknown' | 'neutral';

interface StatusBadgeProps {
  tone: StatusTone;
  /** 색만으로 구분하지 않도록 항상 텍스트를 함께 표시한다(예: 정상·경보·미확인). */
  label: string;
}

const TONE_SYMBOL: Record<StatusTone, string> = {
  normal: '●',
  warning: '▲',
  unknown: '?',
  neutral: '■',
};

/** 상태 배지. 색과 텍스트(및 모양 기호)를 함께 표시한다. */
export function StatusBadge({ tone, label }: StatusBadgeProps) {
  return (
    <span className={`status-badge status-badge--${tone}`} data-tone={tone}>
      <span className="status-badge__symbol" aria-hidden="true">
        {TONE_SYMBOL[tone]}
      </span>
      {label}
    </span>
  );
}
