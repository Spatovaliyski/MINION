import type { SetupView } from '@orc/contracts';
import { render, screen } from '@testing-library/react';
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
});
