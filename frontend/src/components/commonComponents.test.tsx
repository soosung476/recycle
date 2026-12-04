import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { lazy, Suspense, useState, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DelayedSpinner, HAND_OFF_WINDOW_MS, SPINNER_DELAY_MS } from './DelayedSpinner';
import { ErrorNotice } from './ErrorNotice';
import { ScreenLoading } from './ScreenLoading';
import { Spinner } from './Spinner';
import { StatusBadge } from './StatusBadge';

describe('Spinner', () => {
  it('role="status"와 접근 가능한 텍스트를 가진다', () => {
    render(<Spinner />);
    expect(screen.getByRole('status')).toHaveTextContent('불러오는 중입니다');
  });

  it('안내 문구를 바꿀 수 있다', () => {
    render(<Spinner label="목록을 불러오는 중입니다" />);
    expect(screen.getByRole('status')).toHaveTextContent('목록을 불러오는 중입니다');
  });
});

describe('StatusBadge', () => {
  it.each([
    ['normal', '정상'],
    ['warning', '경보'],
    ['unknown', '미확인'],
  ] as const)('%s 상태를 색 클래스와 텍스트(%s)로 함께 표시한다', (tone, label) => {
    render(<StatusBadge tone={tone} label={label} />);
    const badge = screen.getByText(label);
    expect(badge).toHaveClass('status-badge', `status-badge--${tone}`);
    expect(badge).toHaveAttribute('data-tone', tone);
  });
});

describe('ErrorNotice', () => {
  it('"데이터를 불러오지 못했습니다"와 다시 시도 버튼을 보여 주고 누르면 onRetry를 부른다', async () => {
    const onRetry = vi.fn();
    render(<ErrorNotice onRetry={onRetry} />);

    expect(screen.getByRole('alert')).toHaveTextContent('데이터를 불러오지 못했습니다');
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('다시 불러오는 중이면 버튼을 잠근다', () => {
    render(<ErrorNotice onRetry={() => {}} retrying />);
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeDisabled();
  });
});

describe('DelayedSpinner와 지연 로딩 대체 화면(가짜 타이머)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** 데이터를 불러오는 중인 화면. done이 되면 스피너 대신 내용을 보인다. */
  function DataScreen({ done }: { done: boolean }) {
    return done ? <p>내용</p> : <DelayedSpinner label="데이터를 불러오는 중입니다" />;
  }

  /** 화면 코드를 손으로 내려 주는 지연 로딩 화면과 데이터 완료 스위치 */
  function setup() {
    let loadScreen: () => void = () => {};
    const LazyScreen = lazy(
      () =>
        new Promise<{ default: ComponentType<{ done: boolean }> }>((resolve) => {
          loadScreen = () => resolve({ default: DataScreen });
        }),
    );
    let finishData: () => void = () => {};
    function Host() {
      const [done, setDone] = useState(false);
      finishData = () => setDone(true);
      return (
        <Suspense fallback={<ScreenLoading title="화면" label="화면을 불러오는 중입니다" />}>
          <LazyScreen done={done} />
        </Suspense>
      );
    }
    render(<Host />);
    return {
      loadScreen: async () => {
        await act(async () => {
          loadScreen();
        });
      },
      finishData: () => act(() => finishData()),
      advance: (ms: number) => act(() => vi.advanceTimersByTime(ms)),
    };
  }

  function placeholder() {
    return document.querySelector('.spinner-placeholder');
  }

  it('대체 화면의 스피너가 보인 뒤 화면 코드가 로드되어 데이터를 불러오는 중이면 자리표시로 돌아가지 않고 스피너가 계속 보인다', async () => {
    const view = setup();
    view.advance(SPINNER_DELAY_MS - 1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(placeholder()).not.toBeNull();
    view.advance(1);
    expect(screen.getByRole('status')).toHaveTextContent('화면을 불러오는 중입니다');

    await view.loadScreen();

    // 화면의 데이터 로딩 스피너가 곧바로 보인다(300ms 지연을 다시 시작하지 않는다).
    expect(screen.getByRole('status')).toHaveTextContent('데이터를 불러오는 중입니다');
    expect(placeholder()).toBeNull();
    view.advance(SPINNER_DELAY_MS);
    expect(screen.getByRole('status')).toHaveTextContent('데이터를 불러오는 중입니다');

    view.finishData();
    expect(screen.getByText('내용')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('화면 코드와 데이터를 합쳐 300ms보다 빨리 끝나면 스피너를 띄우지 않는다', async () => {
    const view = setup();
    view.advance(100);
    await view.loadScreen();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(placeholder()).not.toBeNull();

    view.advance(SPINNER_DELAY_MS - 100 - 1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    view.finishData();
    view.advance(SPINNER_DELAY_MS);

    expect(screen.getByText('내용')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('대체 화면에서 보낸 시간만큼 지연이 줄어, 시작부터 300ms가 되면 데이터 로딩 스피너를 보인다', async () => {
    const view = setup();
    view.advance(100);
    await view.loadScreen();

    view.advance(SPINNER_DELAY_MS - 100 - 1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    view.advance(1);
    expect(screen.getByRole('status')).toHaveTextContent('데이터를 불러오는 중입니다');
  });

  it('대체 화면과 무관하게 나중에 나타난 스피너는 300ms를 처음부터 기다린다', () => {
    function Later() {
      const [shown, setShown] = useState(false);
      return shown ? (
        <DelayedSpinner label="나중 스피너" />
      ) : (
        <button type="button" onClick={() => setShown(true)}>
          보이기
        </button>
      );
    }
    render(<Later />);
    vi.advanceTimersByTime(5000);
    act(() => screen.getByRole('button', { name: '보이기' }).click());

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS - 1));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole('status')).toHaveTextContent('나중 스피너');
  });

  /** 넘겨주는 스피너와, 버튼으로 나중에 마운트하는 일반 스피너들 */
  function HandOffHost() {
    const [handOffShown, setHandOffShown] = useState(true);
    const [first, setFirst] = useState(false);
    const [later, setLater] = useState(false);
    return (
      <>
        {handOffShown && <DelayedSpinner label="넘겨주는 스피너" handOff />}
        {first && <DelayedSpinner label="첫 스피너" />}
        {later && <DelayedSpinner label="나중 스피너" />}
        <button type="button" onClick={() => setHandOffShown(false)}>
          넘겨주는 스피너 닫기
        </button>
        <button type="button" onClick={() => setFirst(true)}>
          첫 스피너 보이기
        </button>
        <button type="button" onClick={() => setLater(true)}>
          나중 스피너 보이기
        </button>
      </>
    );
  }

  function click(name: string) {
    act(() => screen.getByRole('button', { name }).click());
  }

  /** 나중 스피너가 처음부터 300ms 지연을 다시 세는지 확인한다. */
  function expectLaterWaitsFullDelay() {
    click('나중 스피너 보이기');
    expect(screen.queryByText('나중 스피너')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS - 1));
    expect(screen.queryByText('나중 스피너')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('나중 스피너')).toBeInTheDocument();
  }

  it('넘겨주는 스피너가 아직 마운트된 동안 마운트된 무관한 스피너는 이어 받지 않고 300ms 동안 보이지 않으며, 기록을 쓰지 않아 넘겨주는 스피너가 사라진 직후 마운트된 스피너는 이어 받는다', () => {
    render(<HandOffHost />);
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS));
    expect(screen.getByText('넘겨주는 스피너')).toBeInTheDocument();

    // 넘겨주는 스피너가 화면에 있는 동안 마운트: 이어 받지 않고 지연을 처음부터 센다.
    click('첫 스피너 보이기');
    expect(screen.queryByText('첫 스피너')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.spinner-placeholder')).toHaveLength(1);
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS - 1));
    expect(screen.queryByText('첫 스피너')).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText('첫 스피너')).toBeInTheDocument();

    // 넘겨주는 스피너가 사라진 직후(유효 시간 안) 마운트된 스피너는 이어 받아 곧바로 보인다.
    click('넘겨주는 스피너 닫기');
    act(() => vi.advanceTimersByTime(HAND_OFF_WINDOW_MS));
    click('나중 스피너 보이기');
    expect(screen.getByText('나중 스피너')).toBeInTheDocument();
  });

  it('넘겨주는 스피너가 언마운트된 직후 마운트된 스피너는 이어 받고, 그 뒤 마운트된 스피너는 이어 받지 않는다', () => {
    render(<HandOffHost />);
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS));
    click('넘겨주는 스피너 닫기');
    expect(screen.queryByText('넘겨주는 스피너')).not.toBeInTheDocument();

    click('첫 스피너 보이기');
    expect(screen.getByText('첫 스피너')).toBeInTheDocument();

    // 유효 시간 안이라도 이미 한 번 쓰였으므로 이어 받지 않는다.
    expectLaterWaitsFullDelay();
  });

  it('넘겨주는 스피너가 사라진 뒤 유효 시간이 지나 마운트된 스피너는 이어 받지 않는다', () => {
    render(<HandOffHost />);
    act(() => vi.advanceTimersByTime(SPINNER_DELAY_MS));
    click('넘겨주는 스피너 닫기');

    act(() => vi.advanceTimersByTime(HAND_OFF_WINDOW_MS + 1));
    expectLaterWaitsFullDelay();
  });
});
