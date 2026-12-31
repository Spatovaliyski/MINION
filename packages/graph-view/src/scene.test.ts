import { describe, expect, it } from 'vitest';
import { prepareGraph } from './graph.ts';
import { readLines } from './lines.ts';
import { createPalette, DEFAULT_THEME } from './palette.ts';
import { buildScene, linkPath, NEBULA_LIMIT, pointAlong } from './scene.ts';

const palette = createPalette(DEFAULT_THEME);
const make = (count: number) => {
  const nodes = Array.from({ length: count }, (_, i) => ({ id: `n${i}`, label: `N${i}`, group: i % 4 ? 'skill' : 'feature' }));
  const edges = nodes.map(({ id }, i) => ({ source: i % 9 ? `n${i - (i % 9)}` : 'root', target: id }));
  const graph = prepareGraph({ root: { id: 'root', label: 'P' }, nodes, edges });
  // An even spiral stands in for the layout, which has tests of its own and takes seconds at 2,000 nodes.
  const positions = Float32Array.from({ length: graph.nodes.length * 2 }, (_, k) => {
    const [i, axis] = [k >> 1, k % 2];
    return Math.sqrt(i) * 75 * (axis ? Math.sin(i * 2.4) : Math.cos(i * 2.4));
  });
  return { graph, positions };
};

describe('buildScene', () => {
  it('draws nothing for an empty graph', () => {
    const scene = buildScene(prepareGraph({ root: null, nodes: [], edges: [] }), new Float32Array(0), palette);
    expect(scene.lines.count).toBe(0);
    expect(scene.paths).toEqual([]);
    expect(Object.values(scene.bounds).every(Number.isFinite)).toBe(true);
  });

  it('is the same every time, and finite', () => {
    const { graph, positions } = make(40);
    const [one, two] = [buildScene(graph, positions, palette), buildScene(graph, positions, palette)];
    expect(new Uint8Array(two.lines.data)).toEqual(new Uint8Array(one.lines.data));
    for (const segment of readLines(one.lines)) {
      expect([segment.x0, segment.y1, segment.width0, segment.alpha1].every(Number.isFinite)).toBe(true);
    }
  });

  it('keeps the shape of a node when others are added', () => {
    const shape = (count: number): number[] => {
      const { graph, positions } = make(count);
      const i = graph.index.get('n5')!;
      const lines = [...readLines(buildScene(graph, positions, palette).lines)].filter(({ a, b }) => a === i && b === i);
      return lines.map(({ x0 }) => Math.round((x0 - positions[2 * i]!) * 50));
    };
    expect(shape(30)).toEqual(shape(34));
  });

  it('does not add up to white at a busy root', () => {
    const light = (count: number): number => {
      const { graph, positions } = make(count);
      const own = [...readLines(buildScene(graph, positions, palette).lines)].filter(({ a, b }) => a === 0 || b === 0);
      return own.filter(({ x0, y0 }) => Math.hypot(x0, y0) < 30).reduce((sum, { alpha0, width0 }) => sum + alpha0 * width0, 0);
    };
    // Twelve times the nodes must not mean twelve times the light.
    expect(light(600) / light(50)).toBeLessThan(4);
  });

  it('makes each thread quieter when there are many more links than nodes, and not before', () => {
    const brightest = (linksPerNode: number): number => {
      const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, label: '', group: 'feature' }));
      const edges = nodes.flatMap(({ id }, i) => Array.from({ length: linksPerNode }, (_, k) => ({ source: id, target: `n${(i + k + 1) % 40}` })));
      const { positions } = make(39);
      // The middle of a thread. Its ends also depend on how many others meet there.
      const threads = [...readLines(buildScene(prepareGraph({ root: null, nodes, edges }), positions, palette).lines)].filter(({ a, b }) => a !== b);
      return Math.max(...threads.map(({ alpha0, width0 }) => (width0 < 2 ? alpha0 : 0)));
    };
    expect(brightest(8)).toBeLessThan(brightest(2) * 0.7);
    expect(brightest(1)).toBeCloseTo(brightest(2), 1);
  });

  it('stays within a sensible number of segments for a big graph', () => {
    const { graph, positions } = make(2000);
    expect(buildScene(graph, positions, palette).lines.count).toBeLessThan(330_000);
  }, 40_000);

  it('gives each group a cloud, up to what the shader takes', () => {
    const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, label: '', group: `g${i}` }));
    const graph = prepareGraph({ root: { id: 'r', label: '' }, nodes, edges: [] });
    expect(buildScene(graph, new Float32Array(62), palette).nebulas).toHaveLength(NEBULA_LIMIT);
  });
});

describe('link paths', () => {
  it('starts and ends exactly at the nodes', () => {
    const path = linkPath('a', 'b', 10, 20, 400, -90, 0);
    expect([...path.points.slice(0, 2)]).toEqual([10, 20]);
    expect(path.points.at(-2)).toBeCloseTo(400, 3);
    expect(path.points.at(-1)).toBeCloseTo(-90, 3);
  });

  it('measures along the line and stops at its ends', () => {
    const path = linkPath('a', 'b', 0, 0, 300, 0, 0);
    expect(path.length).toBeGreaterThanOrEqual(300);
    expect(pointAlong(path, -5)).toEqual({ x: 0, y: 0, t: 0 });
    expect(pointAlong(path, path.length * 2).t).toBe(1);
    const middle = pointAlong(path, path.length / 2);
    expect(middle.x).toBeGreaterThan(90);
    expect(middle.x).toBeLessThan(210);
  });

  it('survives two nodes in the same place', () => {
    const path = linkPath('a', 'b', 5, 5, 5, 5, 0);
    expect(path.points.every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(pointAlong(path, 1).x)).toBe(true);
  });
});
