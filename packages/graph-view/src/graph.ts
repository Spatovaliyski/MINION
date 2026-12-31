import { createRandom } from './random.ts';
import type { GraphData } from './types.ts';

export interface PreparedNode {
  id: string;
  label: string;
  group: string;
  isRoot: boolean;
  radius: number;
  degree: number;
  /** -1 far to 1 near. Far nodes are smaller and dimmer, and move less while drifting. */
  depth: number;
  /** 0 to 1. Decides which labels win when there is no room for all. */
  importance: number;
}

export interface PreparedEdge {
  a: number;
  b: number;
  /** Not a link from the data: it only says that this island belongs to the project. */
  membership: boolean;
}

export interface PreparedGraph {
  /** The root first, if there is one, then by id. */
  nodes: PreparedNode[];
  edges: PreparedEdge[];
  index: Map<string, number>;
}

export const ROOT_RADIUS = 21;

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Cleans the input and sorts it, so the picture depends on what is in the graph and not on the order
 * a query returned it in. Links that lead nowhere are left out: they can appear while an index is updating.
 */
export const prepareGraph = ({ root, nodes: inputNodes, edges: inputEdges }: GraphData): PreparedGraph => {
  const unique = new Map(inputNodes.filter(({ id }) => id !== root?.id).map(node => [node.id, node]));
  const sorted = [...unique.values()].sort((a, b) => byText(a.id, b.id));
  const ids = [...(root ? [root.id] : []), ...sorted.map(({ id }) => id)];
  const index = new Map(ids.map((id, i) => [id, i]));

  const pairs = new Map<string, [number, number]>();
  for (const { source, target } of inputEdges) {
    const [from, to] = [index.get(source), index.get(target)];
    if (from === undefined || to === undefined || from === to) continue;
    const [a, b] = [Math.min(from, to), Math.max(from, to)];
    pairs.set(`${a} ${b}`, [a, b]);
  }
  const edges: PreparedEdge[] = [...pairs.values()].map(([a, b]) => ({ a, b, membership: false }));

  const degree = new Array<number>(ids.length).fill(0);
  for (const { a, b } of edges) {
    degree[a]!++;
    degree[b]!++;
  }

  if (root) {
    const parent = ids.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
      return i;
    };
    for (const { a, b } of edges) parent[find(a)] = find(b);
    const best = new Map<number, number>();
    for (let i = 1; i < ids.length; i++) {
      const island = find(i);
      const current = best.get(island);
      if (island !== find(0) && (current === undefined || degree[i]! > degree[current]!)) best.set(island, i);
    }
    for (const b of best.values()) {
      edges.push({ a: 0, b, membership: true });
      degree[0]!++;
      degree[b]!++;
    }
  }
  // Repeated links can arrive in either direction and order; the picture must not change with that.
  edges.sort((one, two) => byText(ids[one.a]!, ids[two.a]!) || byText(ids[one.b]!, ids[two.b]!));

  const topDegree = Math.max(1, ...degree.slice(root ? 1 : 0));
  const nodes = ids.map((id, i): PreparedNode => {
    if (root && i === 0) {
      return { id, label: root.label, group: '', isRoot: true, radius: ROOT_RADIUS, degree: degree[0]!, depth: 0, importance: 1 };
    }
    const { label, group, weight } = unique.get(id)!;
    const random = createRandom(`depth ${id}`);
    const chance = random();
    // Without a weight, a little chance keeps a flat graph from looking like a grid of equal dots.
    const importance = Number.isFinite(weight) ? Math.min(1, Math.max(0, weight!)) : Math.min(1, 0.75 * Math.sqrt(degree[i]! / topDegree) + 0.25 * chance);
    const depth = Math.min(1, Math.max(-1, 0.8 * (2 * importance - 1) + 0.9 * (2 * random() - 1)));
    return { id, label, group, isRoot: false, radius: (5.6 + 5.4 * importance) * (1 + 0.12 * depth), degree: degree[i]!, depth, importance };
  });
  return { nodes, edges, index };
};

export const matchNodes = ({ nodes }: PreparedGraph, query: string): string[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return nodes
    .filter(({ id, label }) => {
      const text = `${label} ${id}`.toLowerCase();
      return words.every(word => text.includes(word));
    })
    .map(({ id }) => id);
};
