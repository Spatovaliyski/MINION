import type { DesktopCheck } from '@orc/contracts';
import { renderHook } from '@testing-library/react';
import { useUpdateChecks } from 'hooks/useUpdateChecks';

const addToast = vi.fn();
vi.mock('hooks/useToast', () => ({ useToast: () => ({ addToast }) }));

const app = () => {
  const stop = vi.fn();
  const onCheck = vi.fn((_take: (check: DesktopCheck) => void) => stop);
  vi.stubGlobal('minionDesktop', { onCheck });
  return { stop, answer: (check: unknown) => onCheck.mock.lastCall![0](check as DesktopCheck) };
};

beforeEach(() => addToast.mockReset());
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useUpdateChecks', () => {
  it.each([
    [{ found: 'nothing', version: '0.2.0' }, 'success', 'appMenu.check.nothing'],
    [{ found: 'update', version: '0.3.0' }, 'info', 'appMenu.check.update'],
    [{ found: 'unpublished' }, 'info', 'appMenu.check.unpublished'],
    [{ found: 'not_yet' }, 'info', 'appMenu.check.not_yet'],
    [{ found: 'error' }, 'error', 'appMenu.check.error'],
    [{ found: 'from a newer app' }, 'error', 'appMenu.check.error'],
  ])('should show %o', (check, kind, message) => {
    const { answer } = app();
    renderHook(useUpdateChecks);

    answer(check);

    expect(addToast).toHaveBeenCalledExactlyOnceWith({ kind, message });
  });

  it('should stop listening when it goes, so that the app shows the answer', () => {
    const { stop } = app();
    const { unmount } = renderHook(useUpdateChecks);

    unmount();

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it.each([['a browser', undefined], ['an older app', { menu: vi.fn() }]])('should do nothing in %s', (_, bridge) => {
    vi.stubGlobal('minionDesktop', bridge);

    expect(() => renderHook(useUpdateChecks)).not.toThrow();
  });
});
