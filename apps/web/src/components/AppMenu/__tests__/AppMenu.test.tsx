import type { DesktopMenuState } from '@orc/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AppMenu } from '..';

const toastError = vi.fn();
vi.mock('hooks/useErrorToast', () => ({ useErrorToast: () => ({ toastError }) }));

const setup = async (state: DesktopMenuState | null) => {
  const bridge = { openPreview: vi.fn(), onMark: vi.fn(), menu: vi.fn(async () => state), act: vi.fn(async () => {}) };
  vi.stubGlobal('minionDesktop', bridge);
  await act(async () => void render(<AppMenu>MINION</AppMenu>));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'appMenu.label' })));
  return bridge;
};

const items = () => [...screen.getByRole('menu').querySelectorAll('button')].map(item => item.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AppMenu', () => {
  it('should be only the name in a browser', () => {
    render(<AppMenu>MINION</AppMenu>);

    expect(screen.getByText('MINION')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('should not add anything to the corner of a page in a browser', () => {
    const { container } = render(<AppMenu isInCorner>MINION</AppMenu>);

    expect(container.innerHTML).toBe('');
  });

  it('should offer what the menu bar did for this computer', async () => {
    const bridge = await setup({ isRemote: false, startsAtSignIn: false, update: { step: 'none' } });

    expect(items()).toEqual([
      'appMenu.connect',
      'appMenu.open_in_browser',
      'appMenu.at_sign_in',
      'appMenu.check_for_update',
      'appMenu.reload',
      'appMenu.zoom_in',
      'appMenu.zoom_out',
      'appMenu.zoom_reset',
      'appMenu.quit_local',
    ]);
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'appMenu.at_sign_in' }));
    expect(bridge.act).toHaveBeenCalledWith('startAtSignIn');
  });

  it('should offer the way back while it shows another computer', async () => {
    const bridge = await setup({ isRemote: true, startsAtSignIn: null });

    expect(items()).not.toContain('appMenu.at_sign_in');
    expect(items()).not.toContain('appMenu.open_in_browser');
    expect(items()).toContain('appMenu.quit');
    fireEvent.click(screen.getByRole('menuitem', { name: 'appMenu.use_this_computer' }));
    expect(bridge.act).toHaveBeenCalledWith('useThisComputer');
  });

  it('should still connect and quit when the app says nothing about itself', async () => {
    await setup(null);

    expect(items()).toEqual(['appMenu.connect', 'appMenu.reload', 'appMenu.zoom_in', 'appMenu.zoom_out', 'appMenu.zoom_reset', 'appMenu.quit']);
  });
});
