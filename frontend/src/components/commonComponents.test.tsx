import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ErrorNotice } from './ErrorNotice';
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
