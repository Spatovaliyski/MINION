import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGestures, wheelFactor, type GestureHandlers } from './gestures.ts';

const handlers = () => ({ pan: vi.fn(), pinch: vi.fn(), tap: vi.fn(), end: vi.fn() }) satisfies GestureHandlers;
let on: ReturnType<typeof handlers>;
let gestures: ReturnType<typeof createGestures>;
beforeEach(() => {
  on = handlers();
  gestures = createGestures(on);
});

describe('one pointer', () => {
  it('taps when it hardly moves', () => {
    gestures.down(1, 50, 50, 'touch', 0);
    gestures.move(1, 54, 53);
    gestures.up(1, 54, 53, 120);
    expect(on.tap).toHaveBeenCalledExactlyOnceWith(50, 50, 'touch', 1);
    expect(on.pan).not.toHaveBeenCalled();
  });

  it('pans when it moves, without losing the first pixels', () => {
    gestures.down(1, 50, 50, 'mouse', 0);
    gestures.move(1, 53, 50);
    gestures.move(1, 70, 45);
    gestures.move(1, 75, 45);
    gestures.up(1, 75, 45, 200);
    expect(on.pan.mock.calls.reduce(([x, y], [dx, dy]) => [x + dx, y + dy], [0, 0])).toEqual([25, -5]);
    expect(on.tap).not.toHaveBeenCalled();
    expect(on.end).toHaveBeenCalledOnce();
  });

  it('counts a quick second tap in the same place', () => {
    for (const [at, x] of [[0, 10], [200, 14], [900, 14], [1000, 300]] as const) {
      gestures.down(1, x, 10, 'touch', at);
      gestures.up(1, x, 10, at + 50);
    }
    expect(on.tap.mock.calls.map(call => call[3])).toEqual([1, 2, 1, 1]);
  });

  it('is no tap after a long press or a cancel', () => {
    gestures.down(1, 10, 10, 'touch', 0);
    gestures.up(1, 10, 10, 900);
    gestures.down(1, 10, 10, 'touch', 1000);
    gestures.cancel(1);
    expect(on.tap).not.toHaveBeenCalled();
  });
});

describe('two fingers', () => {
  it('zoom around the point between them and move with it', () => {
    gestures.down(1, 100, 100, 'touch', 0);
    gestures.down(2, 200, 100, 'touch', 10);
    gestures.move(2, 300, 100);
    expect(on.pinch).toHaveBeenLastCalledWith(200, 100, 2, 50, 0);
  });

  it('leave the remaining finger panning without a jump, and never tap', () => {
    gestures.down(1, 100, 100, 'touch', 0);
    gestures.down(2, 200, 100, 'touch', 10);
    gestures.up(1, 100, 100, 50);
    gestures.move(2, 203, 101);
    gestures.up(2, 203, 101, 90);
    expect(on.pan.mock.calls).toEqual([[3, 1]]);
    expect(on.tap).not.toHaveBeenCalled();
    expect(on.end).toHaveBeenCalledOnce();
  });

  it('ignore a third finger and unknown pointers', () => {
    gestures.move(9, 1, 1);
    gestures.up(9, 1, 1, 1);
    gestures.down(1, 100, 100, 'touch', 0);
    gestures.down(2, 200, 100, 'touch', 0);
    gestures.down(3, 0, 0, 'touch', 0);
    gestures.move(3, 500, 500);
    expect(on.pinch).not.toHaveBeenCalled();
  });

  it('do not divide by zero when they touch', () => {
    gestures.down(1, 100, 100, 'touch', 0);
    gestures.down(2, 100, 100, 'touch', 0);
    gestures.move(2, 110, 100);
    expect(Number.isFinite(on.pinch.mock.calls[0]![2])).toBe(true);
  });
});

it('turns the wheel into the same zoom for lines, pages and pixels, within limits', () => {
  expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1);
  expect(wheelFactor(100, 0, false) * wheelFactor(-100, 0, false)).toBeCloseTo(1);
  expect(wheelFactor(3, 1, false)).toBeLessThan(1);
  expect(wheelFactor(-5, 0, true)).toBeGreaterThan(wheelFactor(-5, 0, false));
  expect(wheelFactor(-1e9, 0, false)).toBeLessThan(2);
});
