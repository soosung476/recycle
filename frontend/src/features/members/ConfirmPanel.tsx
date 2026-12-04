import { useEffect, useId, useRef, type ReactNode } from 'react';

interface ConfirmPanelProps {
  /** 확인 영역 이름(예: '회원 비활성화 확인') */
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  /** 취소하면 부른 쪽이 원래 버튼으로 초점을 돌린다. */
  onCancel: () => void;
  /** 요청 중이면 두 버튼을 잠근다. */
  busy?: boolean;
  /** 되돌릴 수 없는 조작이면 경고색으로 보인다. */
  danger?: boolean;
}

/**
 * 화면 안 확인 단계(R-8 ④). 브라우저 대화상자(window.confirm 등)를 쓰지 않는다.
 * 열리면 확인 버튼에 초점을 둔다.
 */
export function ConfirmPanel({
  title,
  children,
  confirmLabel,
  onConfirm,
  onCancel,
  busy = false,
  danger = false,
}: ConfirmPanelProps) {
  const titleId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    confirmRef.current?.focus();
  }, []);

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={danger ? 'confirm-panel confirm-panel--danger' : 'confirm-panel'}
    >
      <p id={titleId} className="confirm-panel__title">
        {title}
      </p>
      <div className="confirm-panel__body">{children}</div>
      <div className="form-actions">
        <button
          ref={confirmRef}
          type="button"
          className={danger ? 'button button--danger' : 'button'}
          onClick={onConfirm}
          disabled={busy}
        >
          {confirmLabel}
        </button>
        <button type="button" className="button button--secondary" onClick={onCancel} disabled={busy}>
          취소
        </button>
      </div>
    </div>
  );
}
