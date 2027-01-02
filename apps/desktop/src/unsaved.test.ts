import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasUnsaved } from './unsaved.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('hasUnsaved', () => {
  it('asks the page, and takes nothing but a clear yes', async () => {
    for (const [answer, expected] of [[true, true], [false, false], ['yes', false], [undefined, false]] as const) {
      expect(await hasUnsaved({ executeJavaScript: async () => answer })).toBe(expected);
    }
  });

  it('lets a page go that is broken or does not answer', async () => {
    expect(await hasUnsaved({ executeJavaScript: () => Promise.reject(new Error('gone')) })).toBe(false);
    const silent = hasUnsaved({ executeJavaScript: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await silent).toBe(false);
  });
});
