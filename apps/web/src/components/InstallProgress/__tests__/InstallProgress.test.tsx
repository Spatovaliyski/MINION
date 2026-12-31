import type { InstallView } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { InstallProgress } from '..';

const view = (o: Partial<InstallView> = {}): InstallView => ({ id: 'i1', name: 'codex', version: '1.0.0', state: 'installing', phase: 'downloading', receivedBytes: 40, totalBytes: 100, problem: null, ...o });
const show = (install: InstallView, onStop = vi.fn()) => (render(<InstallProgress install={install} stopping={false} onStop={onStop} />), onStop);

describe('InstallProgress', () => {
  it('should show how much has come, and stop it', () => {
    const onStop = show(view());

    expect((screen.getByRole('progressbar') as HTMLProgressElement).value).toBe(40);
    fireEvent.click(screen.getByRole('button', { name: 'agents.stop' }));
    expect(onStop).toHaveBeenCalled();
  });

  it('should not pretend to know how long unpacking takes', () => {
    show(view({ phase: 'unpacking' }));

    expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false);
    expect(screen.queryByText('agents.amount')).toBeNull();
  });

  it('should say why it failed', () => {
    show(view({ state: 'failed', problem: 'disk' }));

    expect(screen.getByRole('alert').textContent).toBe('agents.problem.disk');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
