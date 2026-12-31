import { describe, expect, it } from 'vitest';
import { createSparks, SPARK_LIMIT, sparkCount } from './sparks.ts';

const lengths = (count: number): number[] => Array.from({ length: count }, (_, i) => 150 + (i % 7) * 60);

describe('sparks', () => {
  it('stay few, whatever the size of the graph', () => {
    expect(sparkCount(0)).toBe(0);
    expect(sparkCount(1)).toBe(1);
    expect(sparkCount(90)).toBeLessThan(30);
    expect(sparkCount(5000)).toBe(SPARK_LIMIT);
  });

  it('travel from one end to the other and then take another link', () => {
    const sparks = createSparks(lengths(80));
    const seen = new Set<number>();
    for (let i = 0; i < 900; i++) {
      for (const { link, distance } of sparks.step(1 / 60)) {
        seen.add(link);
        expect(distance).toBeGreaterThanOrEqual(0);
        expect(distance).toBeLessThanOrEqual(lengths(80)[link]!);
      }
    }
    expect(seen.size).toBeGreaterThan(sparkCount(80));
  });

  it('do not all start at a node at the same moment', () => {
    const shares = createSparks(lengths(80)).step(0).map(({ link, distance }) => distance / lengths(80)[link]!);
    expect(Math.max(...shares) - Math.min(...shares)).toBeGreaterThan(0.5);
  });

  it('mostly follow the active links', () => {
    const sparks = createSparks(lengths(200));
    sparks.setActive(Array.from({ length: 15 }, (_, i) => i + 3));
    let [active, all] = [0, 0];
    for (let i = 0; i < 3000; i++) {
      for (const { link } of sparks.step(1 / 30)) {
        if (i < 600) continue;
        all++;
        if (link >= 3 && link < 18) active++;
      }
    }
    expect(active / all).toBeGreaterThan(0.5);
  });

  it('do not crowd one link', () => {
    const sparks = createSparks(lengths(200));
    for (let i = 0; i < 500; i++) {
      const links = sparks.step(1 / 30).map(({ link }) => link);
      expect(links.length - new Set(links).size).toBeLessThan(3);
    }
  });

  it('do nothing without links and survive a long pause', () => {
    expect(createSparks([]).step(1)).toEqual([]);
    expect(createSparks(lengths(5)).step(1e6).every(({ distance }) => Number.isFinite(distance))).toBe(true);
  });
});
