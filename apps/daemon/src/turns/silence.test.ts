import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchSilence, type Silence } from './silence.ts';

const LIMIT = 30_000;
let silent = 0;
let watch: Silence;
beforeEach(() => {
  vi.useFakeTimers();
  silent = 0;
  watch = watchSilence(LIMIT, () => void silent++);
});
afterEach(() => {
  watch.stop();
  vi.useRealTimers();
});

it('reports silence once, and only when nothing was heard for the whole time', () => {
  vi.advanceTimersByTime(LIMIT - 1000);
  watch.heard();
  vi.advanceTimersByTime(LIMIT - 1000);
  expect(silent).toBe(0);
  vi.advanceTimersByTime(3 * LIMIT);
  expect(silent).toBe(1);
});

it('stands still while anything is open and starts again after it', () => {
  const [one, two] = [watch.hold(), watch.hold()];
  vi.advanceTimersByTime(5 * LIMIT);
  one();
  vi.advanceTimersByTime(5 * LIMIT);
  expect(silent).toBe(0);
  two();
  // A second call must not count as a sign of life.
  vi.advanceTimersByTime(LIMIT - 2000);
  two();
  expect(silent).toBe(0);
  vi.advanceTimersByTime(3000);
  expect(silent).toBe(1);
});

it('says nothing after it was stopped', () => {
  watch.stop();
  vi.advanceTimersByTime(5 * LIMIT);
  expect(silent).toBe(0);
});
