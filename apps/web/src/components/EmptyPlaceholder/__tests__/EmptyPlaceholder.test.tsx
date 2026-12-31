import { fireEvent, render, screen } from '@testing-library/react';
import { Inbox } from 'lucide-react';
import { EmptyPlaceholder } from '..';

describe('EmptyPlaceholder', () => {
  it('should render the message under its icon, without a button', () => {
    const { container } = render(<EmptyPlaceholder icon={Inbox} message="nothing here" />);

    expect(screen.getByText('nothing here')).toBeTruthy();
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('should say what it is about above the message', () => {
    render(<EmptyPlaceholder icon={Inbox} title="No notes yet" message="nothing here" />);

    expect(screen.getByText('No notes yet')).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('should mark what went wrong', () => {
    const { container, rerender } = render(<EmptyPlaceholder icon={Inbox} message="m" />);
    expect(container.firstElementChild!.classList).not.toContain('problem');

    rerender(<EmptyPlaceholder icon={Inbox} isProblem message="m" className="mine" />);

    expect(container.firstElementChild!.classList).toContain('problem');
    expect(container.firstElementChild!.classList).toContain('mine');
  });

  it('should fit in the place of a row, with a small button', () => {
    const { container } = render(<EmptyPlaceholder icon={Inbox} isRow isProblem message="not loaded" cta={{ message: 'again', action: vi.fn() }} />);

    expect(container.firstElementChild!.classList).toContain('row');
    expect(container.querySelector('svg')!.getAttribute('width')).toBe('16');
    expect(screen.getByRole('button', { name: 'again' }).className).toContain('sm');
  });

  it('should call the cta action', () => {
    const action = vi.fn();
    render(<EmptyPlaceholder icon={Inbox} message="m" cta={{ message: 'create', action }} />);

    fireEvent.click(screen.getByRole('button', { name: 'create' }));

    expect(action).toHaveBeenCalledTimes(1);
  });
});
