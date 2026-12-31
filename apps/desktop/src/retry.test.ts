import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRetry } from './retry.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** How long each of these failed tries waits for the next, in seconds. */
const waits = (retry: ReturnType<typeof createRetry>, run: ReturnType<typeof vi.fn>, tries: number): number[] =>
  Array.from({ length: tries }, () => {
    const from = Date.now();
    retry.later();
    vi.advanceTimersToNextTimer();
    expect(run).toHaveBeenCalled();
    return (Date.now() - from) / 1000;
  });

describe('createRetry', () => {
  it('waits longer after each failed try, up to five minutes, and starts over once it worked', () => {
    const run = vi.fn();
    const retry = createRetry(run);

    expect(waits(retry, run, 9)).toEqual([5, 10, 20, 40, 80, 160, 300, 300, 300]);
    retry.stop();
    expect(waits(retry, run, 1)).toEqual([5]);
    expect(run).toHaveBeenCalledTimes(10);
  });

  it('has one try waiting at most, and none after it worked', () => {
    const run = vi.fn();
    const retry = createRetry(run);

    retry.later();
    retry.later();
    expect(vi.getTimerCount()).toBe(1);
    retry.stop();
    vi.runAllTimers();

    expect(run).not.toHaveBeenCalled();
  });
});
