import { describe, expect, it } from 'vitest';
import { isStale, QUOTA_STALE_MS, quotaLevel, readingApplies, windowCovers, workerSlots } from '../index.ts';

const GB = 1024 ** 3;

describe('quotaLevel', () => {
  it.each([
    [null, 'unknown'],
    [0, 'normal'],
    [79.9, 'normal'],
    [80, 'warn'],
    [90, 'wind_down'],
    [96.9, 'wind_down'],
    [97, 'stop'],
    [104, 'stop'],
  ] as const)('%s is %s', (pct, level) => expect(quotaLevel(pct)).toBe(level));
});

describe('readingApplies', () => {
  const now = 10_000_000;

  it('keeps an old reading until its window resets', () => {
    expect(readingApplies({ observedAt: 0, resetsAt: now + 1 }, now)).toBe(true);
    expect(readingApplies({ observedAt: now, resetsAt: now }, now)).toBe(false);
  });

  it('trusts a reading without a reset time only while it is fresh', () => {
    expect(readingApplies({ observedAt: now - QUOTA_STALE_MS, resetsAt: null }, now)).toBe(true);
    expect(readingApplies({ observedAt: now - QUOTA_STALE_MS - 1, resetsAt: null }, now)).toBe(false);
    expect(isStale(now - QUOTA_STALE_MS - 1, now)).toBe(true);
  });
});

describe('windowCovers', () => {
  it.each([
    [null, 'claude-sonnet-5', true],
    ['opus', 'claude-opus-5', true],
    ['opus', 'Claude-Opus-5', true],
    ['opus', 'claude-sonnet-5', false],
    ['opus', null, true],
  ])('a window for %s and work with %s: %s', (window, model, covers) => expect(windowCovers({ model: window }, model)).toBe(covers));
});

describe('workerSlots', () => {
  it('keeps memory for the leads and stays between one and three', () => {
    expect(workerSlots({ ramFree: 6.5 * GB, ramOurs: 0 })).toBe(2);
    expect(workerSlots({ ramFree: 64 * GB, ramOurs: 0 })).toBe(3);
    expect(workerSlots({ ramFree: 1 * GB, ramOurs: 0 })).toBe(1);
    expect(workerSlots({ ramFree: 6.5 * GB, ramOurs: 0 }, null, 1)).toBe(3);
    expect(workerSlots({ ramFree: 6.5 * GB, ramOurs: 0 }, null, 4)).toBe(2);
  });

  it('does not shrink when our own agents use the memory', () => {
    expect(workerSlots({ ramFree: 2 * GB, ramOurs: 6 * GB })).toBe(workerSlots({ ramFree: 8 * GB, ramOurs: 0 }));
  });

  it('follows the owner when set', () => {
    expect(workerSlots({ ramFree: 1 * GB, ramOurs: 0 }, 5)).toBe(5);
  });
});
