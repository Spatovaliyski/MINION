import { describe, expect, it } from 'vitest';
import { prepareGraph, type PreparedGraph } from './graph.ts';
import { createLayout, layoutInput, type LayoutInput } from './layout.ts';
import type { GraphData } from './types.ts';

const sample = (count: number, extra = 0): PreparedGraph => {
  const nodes = Array.from({ length: count + extra }, (_, i) => ({ id: i < count ? `n${i}` : `new${i}`, label: `N${i}`, group: i % 4 ? 'skill' : 'feature' }));
  const edges = nodes.slice(1).map(({ id }, i) => ({ source: `n${Math.floor(i / 7)}`, target: id }));
  const data: GraphData = { root: { id: 'root', label: 'P' }, nodes, edges };
  return prepareGraph(data);
};
const run = (input: LayoutInput): Float32Array => {
  const layout = createLayout(input);
  while (!layout.step(50));
  return layout.positions();
};
const saved = (graph: PreparedGraph, xy: Float32Array) => new Map(graph.nodes.map(({ id }, i) => [id, [xy[2 * i]!, xy[2 * i + 1]!] as const]));
const smallestGap = (xy: Float32Array): number => {
  let gap = Infinity;
  for (let i = 0; i < xy.length; i += 2) for (let j = 0; j < i; j += 2) gap = Math.min(gap, Math.hypot(xy[i]! - xy[j]!, xy[i + 1]! - xy[j + 1]!));
  return gap;
};

describe('layout', () => {
  it('handles no nodes and a lone root', () => {
    expect(run(layoutInput(prepareGraph({ root: null, nodes: [], edges: [] }), new Map(), 1.5))).toHaveLength(0);
    expect([...run(layoutInput(sample(0), new Map(), 1.5))]).toEqual([0, 0]);
  });

  it('gives the same map twice, with room between nodes and the root in the middle', () => {
    const graph = sample(70);
    const xy = run(layoutInput(graph, new Map(), 1.5));
    expect(run(layoutInput(graph, new Map(), 1.5))).toEqual(xy);
    expect([xy[0], xy[1]]).toEqual([0, 0]);
    expect(xy.every(Number.isFinite)).toBe(true);
    expect(smallestGap(xy)).toBeGreaterThan(60);
  });

  it('is wide on a wide screen and tall on a phone', () => {
    const shape = (aspect: number): number => {
      const xy = run(layoutInput(sample(70), new Map(), aspect));
      const spread = (at: number): number => {
        const values = [...xy].filter((_, i) => i % 2 === at);
        return Math.max(...values) - Math.min(...values);
      };
      return spread(0) / spread(1);
    };
    // As wide or tall as the screen, so that no side of it stays empty.
    expect(shape(1.7)).toBeCloseTo(1.7, 1);
    expect(shape(0.6)).toBeCloseTo(0.6, 1);
  });

  it('needs no work when every place is known', () => {
    const graph = sample(30);
    const xy = run(layoutInput(graph, new Map(), 1.5));
    const again = layoutInput(graph, saved(graph, xy), 1.5);
    expect(again.pending).toBe(0);
    expect(run(again)).toEqual(xy);
  });

  it('leaves known nodes exactly in place when a few are added', () => {
    const before = sample(70);
    const known = saved(before, run(layoutInput(before, new Map(), 1.5)));
    const after = sample(70, 5);
    const input = layoutInput(after, known, 1.5);
    expect(input.pending).toBe(5);
    const xy = run(input);
    for (const [id, [x, y]] of known) {
      const i = after.index.get(id)!;
      expect([xy[2 * i], xy[2 * i + 1]]).toEqual([x, y]);
    }
    expect(smallestGap(xy)).toBeGreaterThan(35);
  });

  it('puts a new node near what it is linked to', () => {
    const before = sample(70);
    const known = saved(before, run(layoutInput(before, new Map(), 1.5)));
    const after = sample(70, 1);
    const xy = run(layoutInput(after, known, 1.5));
    const [added, parent] = [after.index.get('new70')!, after.index.get('n9')!];
    expect(Math.hypot(xy[2 * added]! - xy[2 * parent]!, xy[2 * added + 1]! - xy[2 * parent + 1]!)).toBeLessThan(420);
  });

  it('ignores saved places that are not numbers', () => {
    const graph = sample(3);
    const input = layoutInput(graph, new Map([['n1', [Number.NaN, 4] as const], ['n2', [1e12, 0] as const]]), 1.5);
    expect(input.pending).toBe(3);
  });
});
