import type { DesktopUpdate } from '@orc/contracts';
import { fireEvent, render, screen } from '@testing-library/react';
import { UpdateCard } from '..';

const install = vi.fn();
let update: Exclude<DesktopUpdate, { step: 'none' }> | null = null;
vi.mock('hooks/useDesktopUpdate', () => ({ useDesktopUpdate: () => ({ update, install }) }));

beforeEach(() => {
  vi.clearAllMocks();
  update = null;
});

describe('UpdateCard', () => {
  it('should be nothing while there is no new version', () => {
    const { container } = render(<UpdateCard />);

    expect(container.innerHTML).toBe('');
  });

  it.each([
    ['available', 'appMenu.update_available'],
    ['ready', 'appMenu.update_ready'],
    ['waiting', 'appMenu.update_waiting'],
  ] as const)('should say what a press does when an update is %s', (step, action) => {
    update = { step, version: '0.3.0' };
    render(<UpdateCard />);

    const card = screen.getByRole('button', { name: /appMenu.update_found/ });
    expect(card.textContent).toContain('0.3.0');
    expect(card.textContent).toContain(action);

    fireEvent.click(card);
    expect(install).toHaveBeenCalledTimes(1);
  });

  it('should be an icon with a name in the small side bar', () => {
    update = { step: 'ready', version: '0.3.0' };
    render(<UpdateCard isSmall />);

    const button = screen.getByRole('button', { name: 'appMenu.update_ready' });
    expect(button.textContent).toBe('');

    fireEvent.click(button);
    expect(install).toHaveBeenCalledTimes(1);
  });
});
