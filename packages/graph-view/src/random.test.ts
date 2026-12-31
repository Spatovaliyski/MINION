import { describe, expect, it } from 'vitest';
import { createRandom, hashText } from './random.ts';

describe('createRandom', () => {
  it('repeats the same numbers for the same seed', () => {
    const [a, b] = [createRandom('node-1'), createRandom('node-1')];
    expect(Array.from({ length: 5 }, a)).toEqual(Array.from({ length: 5 }, b));
  });

  it('gives neighbouring seeds unrelated numbers', () => {
    const firsts = Array.from({ length: 400 }, (_, i) => createRandom(`node-${i}`)());
    const mean = firsts.reduce((sum, value) => sum + value, 0) / firsts.length;
    expect(new Set(firsts).size).toBe(400);
    expect(mean).toBeGreaterThan(0.42);
    expect(mean).toBeLessThan(0.58);
    expect(Math.min(...firsts)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...firsts)).toBeLessThan(1);
  });

  it('hashes text outside ASCII', () => {
    expect(hashText('Żółw')).not.toBe(hashText('Zolw'));
  });
});
