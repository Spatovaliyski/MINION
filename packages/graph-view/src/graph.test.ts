import { describe, expect, it } from 'vitest';
import { matchNodes, prepareGraph } from './graph.ts';
import type { GraphData } from './types.ts';

const node = (id: string, group = 'skill') => ({ id, label: `Label ${id}`, group });
const data = (partial: Partial<GraphData>): GraphData => ({ root: { id: 'root', label: 'Project' }, nodes: [], edges: [], ...partial });
const pairs = (graph: ReturnType<typeof prepareGraph>) => graph.edges.map(({ a, b }) => [graph.nodes[a]!.id, graph.nodes[b]!.id]);

describe('prepareGraph', () => {
  it('handles an empty graph and a graph without a root', () => {
    expect(prepareGraph(data({ root: null }))).toMatchObject({ nodes: [], edges: [] });
    expect(prepareGraph(data({})).nodes).toHaveLength(1);
    expect(prepareGraph(data({ root: null, nodes: [node('a')] })).edges).toEqual([]);
  });

  it('does not depend on the order of the input', () => {
    const nodes = [node('b'), node('a'), node('c')];
    const edges = [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }];
    const one = prepareGraph(data({ nodes, edges }));
    const two = prepareGraph(data({ nodes: [...nodes].reverse(), edges: [...edges].reverse() }));
    expect(two.nodes).toEqual(one.nodes);
    expect(pairs(two)).toEqual(pairs(one));
  });

  it('drops repeated nodes, repeated links, links to itself and links to nothing', () => {
    const graph = prepareGraph(
      data({
        nodes: [node('a'), node('a'), node('b'), node('root')],
        edges: [
          { source: 'root', target: 'a' },
          { source: 'a', target: 'b' },
          { source: 'b', target: 'a' },
          { source: 'a', target: 'a' },
          { source: 'a', target: 'gone' },
        ],
      }),
    );
    expect(graph.nodes.map(({ id }) => id)).toEqual(['root', 'a', 'b']);
    expect(pairs(graph)).toEqual([['a', 'b'], ['root', 'a']]);
  });

  it('ties each separate island to the root once, at its best connected node', () => {
    const graph = prepareGraph(
      data({ nodes: [node('a'), node('hub'), node('c'), node('alone')], edges: [{ source: 'a', target: 'hub' }, { source: 'c', target: 'hub' }] }),
    );
    const ties = graph.edges.filter(({ membership }) => membership);
    expect(ties.map(({ b }) => graph.nodes[b]!.id).sort()).toEqual(['alone', 'hub']);
  });

  it('makes important nodes larger and keeps values in range', () => {
    const graph = prepareGraph(data({ nodes: [{ ...node('big'), weight: 9 }, { ...node('small'), weight: Number.NaN }, node('mid')] }));
    const by = Object.fromEntries(graph.nodes.map(n => [n.id, n]));
    expect(by['big']!.radius).toBeGreaterThan(by['small']!.radius);
    for (const { depth, radius } of graph.nodes) {
      expect(Math.abs(depth)).toBeLessThanOrEqual(1);
      expect(Number.isFinite(radius)).toBe(true);
    }
  });
});

describe('matchNodes', () => {
  const graph = prepareGraph(data({ nodes: [{ id: 'src/auth', label: 'Sign In', group: 'feature' }, node('b')] }));
  it('needs every word, in the label or the id', () => {
    expect(matchNodes(graph, ' sign  AUTH ')).toEqual(['src/auth']);
    expect(matchNodes(graph, 'sign b')).toEqual([]);
    expect(matchNodes(graph, '   ')).toEqual([]);
  });
});
