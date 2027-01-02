import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { LentWorkLink } from '..';
import { machine } from '../../../../../../../testing/fixtures';

const shown = vi.hoisted(() => ({ machines: [] as unknown[] }));
vi.mock('hooks/useMachines', () => ({ useMachines: () => shown }));

const show = (machines: unknown[], isSmall = false) => {
  shown.machines = machines;
  return render(<LentWorkLink isSmall={isSmall} />, { wrapper: MemoryRouter });
};
const lending = { ...machine().lending, mode: 'checks' as const };

describe('LentWorkLink', () => {
  it('should not be there on a computer that lends nothing', () => {
    expect(show([machine()]).container.innerHTML).toBe('');
  });

  it('should lead to the work, and say in both sizes when some runs', () => {
    const { unmount } = show([machine({ lending })]);
    expect(screen.getByRole('link', { name: 'lentWork.nav' }).getAttribute('href')).toBe('/work');
    unmount();
    for (const isSmall of [false, true]) {
      const view = show([machine({ lending, running: { there: 0, here: 1 } })], isSmall);
      expect(screen.getByRole('link', { name: 'lentWork.nav, lentWork.nav_running' })).toBeTruthy();
      view.unmount();
    }
  });
});
