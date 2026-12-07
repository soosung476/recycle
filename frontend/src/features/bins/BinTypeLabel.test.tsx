import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BinTypeLabel } from './BinTypeLabel';

describe('BinTypeLabel(U8 유형 아이콘)', () => {
  it.each(['종이팩', '투명페트병'])('%s는 유형 이름과 장식 아이콘을 함께 보인다', (type) => {
    const { container } = render(<BinTypeLabel type={type} />);
    expect(screen.getByText(type)).toBeInTheDocument();
    const icon = container.querySelector(`svg[data-bin-type-icon="${type}"]`);
    expect(icon).not.toBeNull();
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('두 유형의 아이콘 모양이 다르다', () => {
    const paper = render(<BinTypeLabel type="종이팩" />).container.querySelector('svg')?.innerHTML;
    const pet = render(<BinTypeLabel type="투명페트병" />).container.querySelector('svg')?.innerHTML;
    expect(paper).toBeTruthy();
    expect(paper).not.toBe(pet);
  });

  it('아이콘이 없는 유형은 이름만 보인다', () => {
    const { container } = render(<BinTypeLabel type="캔" />);
    expect(screen.getByText('캔')).toBeInTheDocument();
    expect(container.querySelector('svg')).toBeNull();
  });
});
