import { renderHook } from '@testing-library/react';
import { useInterval } from 'hooks/useInterval';

describe('useInterval', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('should run the latest callback without restarting the timer', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(({ callback }) => useInterval(callback, 100), { initialProps: { callback: first } });

    vi.advanceTimersByTime(60);
    rerender({ callback: second });
    vi.advanceTimersByTime(40);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('should pause on null and stop on unmount', () => {
    const callback = vi.fn();
    const { rerender, unmount } = renderHook(({ delay }) => useInterval(callback, delay), {
      initialProps: { delay: null as number | null },
    });

    vi.advanceTimersByTime(500);
    rerender({ delay: 100 });
    vi.advanceTimersByTime(100);
    unmount();
    vi.advanceTimersByTime(500);

    expect(callback).toHaveBeenCalledTimes(1);
  });
});
