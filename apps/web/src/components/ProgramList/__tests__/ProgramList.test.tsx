import type { SetupView } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { ProgramList } from '..';

const program = (name: 'git' | 'claude' | 'codex', status: SetupView['programs'][number]['status']): SetupView['programs'][number] => ({
  name,
  status,
  path: null,
  version: status === 'missing' ? null : '2.1.0',
  source: null,
  minVersion: null,
  installUrl: `https://example.com/${name}`,
  offer: null,
});

describe('ProgramList', () => {
  it('should lead to where the missing one comes from', () => {
    render(<ProgramList programs={[program('git', 'ok'), program('claude', 'ok'), program('codex', 'missing')]} />);

    expect(screen.getByRole('link', { name: 'setup.get' }).getAttribute('href')).toBe('https://example.com/codex');
    expect(screen.getAllByText('setup.version')).toHaveLength(2);
  });

  it('should say when one does not start', () => {
    render(<ProgramList programs={[program('claude', 'missing'), program('codex', 'broken')]} />);

    expect(screen.getByText('setup.program_detail.broken')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'setup.get' })).toHaveLength(2);
  });

  it('should install the one MINION brings, where that is possible', () => {
    const missing = { ...program('git', 'missing'), offer: { version: '2.56.1', downloadBytes: 50 } };
    const start = vi.fn(async () => true);
    const installing = { install: null, isInstalling: false, starting: false, stopping: false, start, stop: async () => {} };
    const { rerender } = render(<ProgramList programs={[missing]} />);
    expect(screen.queryByRole('button', { name: 'agents.install' })).toBeNull();

    rerender(<ProgramList programs={[missing]} installing={installing} />);
    fireEvent.click(screen.getByRole('button', { name: 'agents.install' }));
    expect(start).toHaveBeenCalledWith('git');
  });
});
