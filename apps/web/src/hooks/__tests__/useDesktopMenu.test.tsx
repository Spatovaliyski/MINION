import { act, renderHook } from '@testing-library/react';
import { useDesktopMenu } from 'hooks/useDesktopMenu';

const toastError = vi.fn();
vi.mock('hooks/useErrorToast', () => ({ useErrorToast: () => ({ toastError }) }));

const app = () => {
  const bridge = {
    openPreview: vi.fn(),
    onMark: vi.fn(),
    menu: vi.fn(async () => ({ isRemote: true, startsAtSignIn: null })),
    act: vi.fn(async () => {}),
  };
  vi.stubGlobal('minionDesktop', bridge);
  return bridge;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useDesktopMenu', () => {
  it('should have nothing in a browser', async () => {
    const { result } = renderHook(useDesktopMenu);

    await act(() => result.current.refresh());

    expect(result.current.isThere).toBe(false);
    expect(result.current.state).toBeNull();
  });

  it('should read what the app knows and ask it to act', async () => {
    const bridge = app();
    const { result } = renderHook(useDesktopMenu);

    await act(() => result.current.refresh());
    await act(() => result.current.act('reload'));

    expect(result.current.state).toEqual({ isRemote: true, startsAtSignIn: null });
    expect(bridge.act).toHaveBeenCalledWith('reload');
  });

  it('should tell the owner when the app does not answer', async () => {
    const failure = new Error('gone');
    app().act.mockRejectedValue(failure);
    const { result } = renderHook(useDesktopMenu);

    await act(() => result.current.act('quit'));

    expect(toastError).toHaveBeenCalledWith(failure);
  });
});
