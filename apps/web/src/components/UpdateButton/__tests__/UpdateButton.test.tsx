import type { DesktopUpdate } from '@orc/contracts';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { UpdateButton } from '..';

const toastError = vi.fn();
vi.mock('hooks/useErrorToast', () => ({ useErrorToast: () => ({ toastError }) }));

const setup = async (update: DesktopUpdate | null) => {
  let tell: (next: DesktopUpdate) => void = () => {};
  const bridge = {
    menu: vi.fn(async () => ({ isRemote: false, startsAtSignIn: null, update })),
    act: vi.fn(async () => {}),
    onUpdate: vi.fn((take: typeof tell) => {
      tell = take;
      return vi.fn();
    }),
  };
  vi.stubGlobal('minionDesktop', bridge);
  await act(async () => void render(<UpdateButton />));
  return { bridge, tell: (next: DesktopUpdate) => act(() => tell(next)) };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('UpdateButton', () => {
  it('should be nothing in a browser and in an older desktop app', () => {
    const { container, rerender } = render(<UpdateButton />);
    expect(container.innerHTML).toBe('');

    vi.stubGlobal('minionDesktop', { menu: vi.fn(), act: vi.fn() });
    rerender(<UpdateButton key="older" />);
    expect(container.innerHTML).toBe('');
  });

  it('should offer a version that was found before the page opened', async () => {
    const { bridge } = await setup({ step: 'ready', version: '0.3.0' });

    fireEvent.click(screen.getByRole('button', { name: 'appMenu.update_ready' }));

    expect(bridge.act).toHaveBeenCalledWith('update');
  });

  it('should follow what the app says later', async () => {
    const { tell } = await setup({ step: 'none' });
    expect(screen.queryByRole('button')).toBeNull();

    tell({ step: 'waiting', version: '0.3.0' });

    expect(screen.getByRole('button', { name: 'appMenu.update_waiting' })).toBeTruthy();
  });

  it('should tell the owner when the app does not answer', async () => {
    const failure = new Error('gone');
    const { bridge } = await setup({ step: 'ready', version: '0.3.0' });
    bridge.act.mockRejectedValue(failure);

    await act(async () => void fireEvent.click(screen.getByRole('button')));

    expect(toastError).toHaveBeenCalledWith(failure);
  });
});
