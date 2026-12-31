import { fireEvent, render, screen } from '@testing-library/react';
import { Step } from '..';

describe('Step', () => {
  it('should be named by its question and lead back', () => {
    const back = vi.fn();
    render(<Step heading={{ title: 'Is this computer ready?', text: 'Git is enough.' }} back={back} note="Nothing yet" />);

    expect(screen.getByRole('group', { name: 'Is this computer ready?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'setup.back' }));
    expect(back).toHaveBeenCalled();
  });

  it('should not lead back while that would only look like a cancel', () => {
    render(<Step back={vi.fn()} isBackDisabled />);

    expect((screen.getByRole('button', { name: 'setup.back' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('should take the focus when it takes the place of another step', () => {
    render(<Step isMoved />);

    expect(document.activeElement).toBe(screen.getByRole('group'));
  });

  it('should leave the focus alone on the first one, and have no heading of its own there', () => {
    render(<Step />);

    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
