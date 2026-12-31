import { describe, expect, it } from 'vitest';
import { mixRgb, parseColor, toCss } from './color.ts';

describe('parseColor', () => {
  it.each([
    ['#fff', [1, 1, 1, 1]],
    ['#2ecaff', [46 / 255, 202 / 255, 1, 1]],
    ['#00000080', [0, 0, 0, 128 / 255]],
    ['rgb(255, 0, 51)', [1, 0, 0.2, 1]],
    ['rgba(8, 14, 28, 0.78)', [8 / 255, 14 / 255, 28 / 255, 0.78]],
    ['rgb(8 14 28 / 50%)', [8 / 255, 14 / 255, 28 / 255, 0.5]],
  ])('reads %s', (text, expected) => {
    parseColor(text).forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, 5));
  });

  it.each(['', 'red', '#12', 'var(--brain)', 'rgb(1,2)'])('refuses %j instead of drawing black', text => {
    expect(() => parseColor(text)).toThrow(/colour/);
  });
});

it('mixes and prints colours', () => {
  expect(mixRgb([0, 0, 0], [1, 0.5, 0], 0.5)).toEqual([0.5, 0.25, 0]);
  expect(toCss([1, 0.5, 0], 0.25)).toBe('rgba(255,128,0,0.25)');
});
