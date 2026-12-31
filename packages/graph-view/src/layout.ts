import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';
import type { PreparedGraph } from './graph.ts';
import { createRandom } from './random.ts';

/** Plain data, because it crosses to the worker. */
export interface LayoutInput {
  /** x, y per node: the saved place, or a starting place for the simulation. */
  start: Float32Array;
  /** 1 for nodes that must not move. */
  fixed: Uint8Array;
  /** How many nodes still need a place. */
  pending: number;
  /** x, y per node: the middle of its group's side of the map. */
  centers: Float32Array;
  /** How close others may come, per node. */
  room: Float32Array;
  /** Pairs of node numbers. */
  links: Uint32Array;
  hasRoot: boolean;
  aspect: number;
}

export interface Layout {
  /** Runs some rounds and tells whether the layout is finished. */
  step(rounds: number): boolean;
  positions(): Float32Array;
}

export type KnownPositions = ReadonlyMap<string, readonly [number, number]>;

const ROOT_ROOM = 135;
const NODE_ROOM = 42;
/** Unequal room keeps a big map from settling into a neat grid. */
const EXTRA_ROOM = 38;
/** Beyond this the numbers are damage, not a place, and would push the fitted camera away from everything. */
const FARTHEST = 1e6;
/** With more new nodes than this, holding the old ones still would squeeze the new ones into the gaps. */
const LARGEST_WARM_SHARE = 0.5;
/** More would pull groups apart that belong together. */
const LARGEST_STRETCH = 1.4;

export const isPlace = (place: unknown): place is readonly [number, number] =>
  Array.isArray(place) && place.length >= 2 && [place[0], place[1]].every(value => Number.isFinite(value) && Math.abs(value) < FARTHEST);

/**
 * Each group gets a side of the map. Large groups lie closer to the middle and wrap around the root,
 * and small ones move out to the side, where they stay recognisable.
 */
const groupCenters = (graph: PreparedGraph, spread: number, aspect: number): Map<string, [number, number]> => {
  const counts = new Map<string, number>();
  for (const { group, isRoot } of graph.nodes) if (!isRoot) counts.set(group, (counts.get(group) ?? 0) + 1);
  const total = Math.max(1, [...counts.values()].reduce((sum, count) => sum + count, 0));
  const groups = [...counts].sort(([a, one], [b, two]) => two - one || (a < b ? -1 : 1));
  if (groups.length < 2) return new Map(groups.map(([group]) => [group, [0, 0]]));
  return new Map(
    groups.map(([group, count], i) => {
      const angle = Math.PI * (1.06 + (2 * i) / groups.length) + (aspect < 1 ? Math.PI / 2 : 0);
      const distance = 640 * spread * (1 - count / total);
      return [group, [Math.cos(angle) * distance * Math.min(1.25, Math.sqrt(aspect) + 0.1), Math.sin(angle) * distance * Math.min(1.6, 1 / Math.sqrt(aspect) + 0.1)]];
    }),
  );
};

export const layoutInput = (graph: PreparedGraph, known: KnownPositions, viewAspect: number): LayoutInput => {
  const { nodes, edges } = graph;
  const aspect = Math.min(1.9, Math.max(0.42, Number.isFinite(viewAspect) && viewAspect > 0 ? viewAspect : 1.5));
  const spread = Math.sqrt(Math.max(12, nodes.length) / 67);
  const centers = groupCenters(graph, spread, aspect);
  const places = nodes.map(({ id }) => known.get(id));
  const missing = nodes.filter(({ isRoot }, i) => !isRoot && !isPlace(places[i])).length;
  const warm = missing <= (nodes.length - 1) * LARGEST_WARM_SHARE;

  const input: LayoutInput = {
    start: new Float32Array(nodes.length * 2),
    fixed: new Uint8Array(nodes.length),
    pending: missing,
    centers: new Float32Array(nodes.length * 2),
    room: Float32Array.from(nodes, ({ id, isRoot, radius }) => (isRoot ? ROOT_ROOM : NODE_ROOM + radius + createRandom(`room ${id}`)() * EXTRA_ROOM)),
    links: Uint32Array.from(edges.flatMap(({ a, b }) => [a, b])),
    hasRoot: nodes[0]?.isRoot ?? false,
    aspect,
  };
  nodes.forEach(({ id, group, isRoot }, i) => {
    const place = places[i];
    const center = centers.get(group) ?? [0, 0];
    input.centers.set(isRoot ? [0, 0] : center, 2 * i);
    if (isRoot || isPlace(place)) {
      input.start.set(isRoot ? [0, 0] : [place![0], place![1]], 2 * i);
      input.fixed[i] = isRoot || warm ? 1 : 0;
      return;
    }
    const random = createRandom(`place ${id}`);
    const angle = random() * Math.PI * 2;
    const distance = Math.sqrt(random()) * 520 * spread;
    let [x, y] = [center[0] + Math.cos(angle) * distance * Math.sqrt(aspect), center[1] + (Math.sin(angle) * distance) / Math.sqrt(aspect)];
    if (warm) {
      const neighbours = edges
        .filter(({ a, b }) => a === i || b === i)
        .map(({ a, b }) => (a === i ? b : a))
        .filter(j => !nodes[j]!.isRoot && isPlace(places[j]));
      if (neighbours.length) {
        const mean = (axis: 0 | 1): number => neighbours.reduce((sum, j) => sum + places[j]![axis], 0) / neighbours.length;
        [x, y] = [mean(0) + Math.cos(angle) * 110, mean(1) + Math.sin(angle) * 110];
      }
    }
    input.start.set([x, y], 2 * i);
  });
  return input;
};

/**
 * How much wider or taller a finished map may become to fill the screen. The forces alone always end up rounder
 * than the screen is, which leaves empty sides. Only ever more than 1, so no two nodes come closer.
 */
const stretchTo = (aspect: number, bodies: readonly Body[]): [number, number] => {
  const length = (values: number[]): number => Math.max(...values) - Math.min(...values);
  const [width, height] = [length(bodies.map(({ x }) => x)), length(bodies.map(({ y }) => y))];
  if (!(width > 0 && height > 0)) return [1, 1];
  const missing = (aspect * height) / width;
  return missing > 1 ? [Math.min(LARGEST_STRETCH, missing), 1] : [1, Math.min(LARGEST_STRETCH, 1 / missing)];
};

interface Body extends SimulationNodeDatum {
  number: number;
  x: number;
  y: number;
}

export const createLayout = ({ start, fixed, pending, centers, room, links, hasRoot, aspect }: LayoutInput): Layout => {
  const bodies = Array.from(fixed, (still, i): Body => {
    const [x, y] = [start[2 * i]!, start[2 * i + 1]!];
    return still ? { number: i, x, y, fx: x, fy: y } : { number: i, x, y };
  });
  const bonds: SimulationLinkDatum<Body>[] = [];
  for (let i = 0; i < links.length; i += 2) bonds.push({ source: links[i]!, target: links[i + 1]! });
  // A big graph costs far more per round, and its shape is settled well before the last ones.
  let rounds = pending === 0 ? 0 : Math.round(Math.max(110, 300 - Math.max(0, bodies.length - 150) * 0.15));
  // Groups already spread a wide map sideways, so a tall one needs the stronger push.
  const pull = aspect > 1 ? aspect ** 0.55 : aspect;
  const isRoot = (body: Body): boolean => hasRoot && body.number === 0;
  const simulation = forceSimulation(bodies)
    .stop()
    .alphaDecay(1 - 0.001 ** (1 / Math.max(1, rounds)))
    .force('charge', forceManyBody<Body>().strength(body => (isRoot(body) ? -900 : -430)).distanceMax(760).theta(bodies.length > 800 ? 1.1 : 0.9))
    .force('room', forceCollide<Body>(body => room[body.number]!).iterations(bodies.length > 400 ? 1 : 2))
    .force('links', forceLink<Body, SimulationLinkDatum<Body>>(bonds).distance(({ source, target }) => (isRoot(source as Body) || isRoot(target as Body) ? 330 : 190)).strength(0.045))
    .force('x', forceX<Body>(body => centers[2 * body.number]!).strength(0.05 / pull))
    .force('y', forceY<Body>(body => centers[2 * body.number + 1]!).strength(0.05 * pull));
  return {
    step: count => {
      const now = Math.min(count, rounds);
      simulation.tick(now);
      rounds -= now;
      return rounds === 0;
    },
    positions: () => {
      const result = new Float32Array(bodies.length * 2);
      // Held nodes must stay where they are. The root lies at zero, which doesn't move.
      const isNew = fixed.every((held, i) => !held || (hasRoot && i === 0));
      const [wider, taller] = isNew ? stretchTo(aspect, bodies) : [1, 1];
      bodies.forEach(({ x, y }, i) => {
        // Held nodes give back the very same numbers, so saving and loading never makes the map creep.
        result.set(fixed[i] ? [start[2 * i]!, start[2 * i + 1]!] : [x * wider, y * taller], 2 * i);
      });
      return result;
    },
  };
};
