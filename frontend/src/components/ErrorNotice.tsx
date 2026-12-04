export const LOAD_ERROR_MESSAGE = '데이터를 불러오지 못했습니다';

interface ErrorNoticeProps {
  onRetry: () => void;
  message?: string;
  /** 다시 불러오는 중이면 버튼을 잠근다. */
  retrying?: boolean;
}

/** 조회 실패 안내와 다시 시도 버튼. 빈 목록·0 대신 이 컴포넌트로 실패를 알린다. */
export function ErrorNotice({ onRetry, message = LOAD_ERROR_MESSAGE, retrying = false }: ErrorNoticeProps) {
  return (
    <div role="alert" className="error-notice">
      <p className="error-notice__message">{message}</p>
      <button type="button" className="button" onClick={onRetry} disabled={retrying}>
        다시 시도
      </button>
    </div>
  );
}
