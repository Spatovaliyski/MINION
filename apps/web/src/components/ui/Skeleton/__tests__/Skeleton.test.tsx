import { render } from '@testing-library/react';
import { Skeleton } from '..';

describe('Skeleton', () => {
  it('should be hidden from screen readers', () => {
    const { container } = render(<Skeleton shape="block" className="mine" />);

    expect(container.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    expect(container.firstElementChild!.className).toContain('block');
    expect(container.firstElementChild!.className).toContain('mine');
  });

  it('should draw a row as a tile and two lines', () => {
    const { container } = render(<Skeleton shape="row" />);

    expect(container.firstElementChild!.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelectorAll('.skeleton')).toHaveLength(3);
  });
});
