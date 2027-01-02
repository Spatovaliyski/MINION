import { describe, expect, it } from 'vitest';
import { coarseToFine, partsOf, stretchOf, usOf } from './decoder.ts';
import type { Sample } from './samples.ts';

/** A picture each second. Those at these seconds stand on their own. */
const film = (seconds: number, keys: number[]): Sample[] => Array.from({ length: seconds }, (_, i) => ({ at: i * 1_000_000, offset: i, size: 1, isKey: keys.includes(i) }));
const secondsOf = (samples: readonly Sample[]) => samples.map(({ at }) => at / 1_000_000);

describe('coarseToFine', () => {
  it('has every place once, and is evenly spread from early on', () => {
    for (const count of [0, 1, 2, 7, 16, 300]) expect(coarseToFine(count).toSorted((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, i) => i));
    expect(coarseToFine(16).slice(0, 4).toSorted((a, b) => a - b)).toEqual([0, 4, 8, 12]);
  });
});

describe('stretchOf', () => {
  it('begins at a picture that stands on its own', () => {
    expect(secondsOf(stretchOf(film(10, [0, 4, 8]), 5_500_000, 7_000_000))).toEqual([4, 5, 6, 7]);
    expect(secondsOf(stretchOf(film(10, [0, 4, 8]), 0, 0))).toEqual([0]);
  });

  it('finds every picture again by its time in milliseconds', () => {
    const samples = Array.from({ length: 3_000 }, (_, i): Sample => ({ at: Math.round((i * 1_000_000) / 29.97), offset: i, size: 1, isKey: i === 0 }));
    expect(samples.filter(({ at }) => stretchOf(samples, 0, usOf(at / 1000)).at(-1)!.at !== at)).toEqual([]);
  });

  it('leaves out what comes before the first of them', () => {
    expect(secondsOf(stretchOf(film(4, [2]), 0, 3_000_000))).toEqual([2, 3]);
  });
});

describe('partsOf', () => {
  it('cuts only where a picture stands on its own, and loses none', () => {
    const samples = film(20, [0, 3, 9, 18]);
    const parts = partsOf(samples, 8_000_000);
    expect(parts.map(part => secondsOf(part)[0])).toEqual([0, 9, 18]);
    expect(parts.flat()).toEqual(samples);
  });
});
