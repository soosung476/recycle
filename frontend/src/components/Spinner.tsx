interface SpinnerProps {
  /** 화면 읽기 프로그램이 읽을 안내 문구 */
  label?: string;
  /** 화면 전체를 덮는 크기로 가운데에 표시한다. */
  fullScreen?: boolean;
}

/** 로딩 스피너(U10). `role="status"`와 접근 가능한 텍스트를 함께 둔다. */
export function Spinner({ label = '불러오는 중입니다', fullScreen = false }: SpinnerProps) {
  return (
    <div role="status" className={fullScreen ? 'spinner spinner--full' : 'spinner'}>
      <span className="spinner__circle" aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </div>
  );
}
