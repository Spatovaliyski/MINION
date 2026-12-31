import type { SetupView } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { setup } from '../../../../../testing/fixtures';
import { ComputerStep } from '..';

const show = (view: SetupView | null, onNext = vi.fn(), refetch = vi.fn()) => {
  render(<ComputerStep computer={{ setup: view, error: false, loading: false, refetch }} onNext={onNext} />);
  return { onNext, refetch, next: screen.getByRole('button', { name: 'setup.next' }) as HTMLButtonElement };
};

describe('ComputerStep', () => {
  it('should continue once the PC has what agents need, and check again when asked', () => {
    const { next, onNext, refetch } = show(setup());
    expect(screen.getByRole('status').textContent).toBe('setup.ready');

    fireEvent.click(next);
    fireEvent.click(screen.getByRole('button', { name: 'setup.check_again' }));
    expect(onNext).toHaveBeenCalled();
    expect(refetch).toHaveBeenCalled();
  });

  it('should say what is missing and wait for it', () => {
    const { next } = show(setup({ ready: false }));

    expect(next.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('setup.need_git');
  });

  it('should say when the programs could not be checked', () => {
    const { next } = show(null);

    expect(next.disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('setup.check_failed');
  });
});
