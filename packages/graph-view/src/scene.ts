import type { Bounds } from './camera.ts';
import { boundsOf } from './camera.ts';
import { mixRgb, type Rgb } from './color.ts';
import type { PreparedGraph, PreparedNode } from './graph.ts';
import { createLineBuffer, type LineBuffer, type LinePoint } from './lines.ts';
import type { GroupColors, Palette } from './palette.ts';
import { createRandom, type Random } from './random.ts';

/** World units that a node with depth 1 moves by at the end of a drift. */
export const DEPTH_REACH = 34;
/** As many clouds as the nebula shader has room for. */
export const NEBULA_LIMIT = 8;
/** x, y, radius, kind or seed, r, g, b, light, depth */
export const DOT_FLOATS = 9;

export interface Path {
  /** x, y pairs. */
  points: Float32Array;
  /** Distance from the start to each point. */
  distances: Float32Array;
  length: number;
}

export interface Nebula {
  x: number;
  y: number;
  radius: number;
  color: Rgb;
}

export interface Scene {
  lines: LineBuffer;
  /** Nodes, in graph order. The fourth number is a seed for the shape of the body. */
  nodes: Float32Array;
  /** Dust. The fourth number says how soft it is. */
  dust: Float32Array;
  /** One per link, for the sparks. */
  paths: Path[];
  colors: Rgb[];
  nebulas: Nebula[];
  bounds: Bounds;
}

/** Up to this many, every link gets its full light. */
const LINKS_PER_NODE = 2;

/** Far nodes give less light. It carries the depth of the picture, together with their size. */
export const depthLight = (depth: number): number => 0.72 + 0.28 * depth;

const range = (random: Random, from: number, to: number): number => from + random() * (to - from);

export const pointAlong = ({ points, distances, length }: Path, distance: number): { x: number; y: number; t: number } => {
  const last = distances.length - 1;
  if (distance <= 0 || length === 0) return { x: points[0]!, y: points[1]!, t: 0 };
  if (distance >= length) return { x: points[2 * last]!, y: points[2 * last + 1]!, t: 1 };
  let [low, high] = [0, last];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (distances[middle]! <= distance) low = middle;
    else high = middle;
  }
  const share = (distance - distances[low]!) / Math.max(1e-6, distances[high]! - distances[low]!);
  return {
    x: points[2 * low]! + (points[2 * high]! - points[2 * low]!) * share,
    y: points[2 * low + 1]! + (points[2 * high + 1]! - points[2 * low + 1]!) * share,
    t: distance / length,
  };
};

/** A slack, slightly wavy curve. `strand` gives the thinner threads that run beside the first one. */
export const linkPath = (from: string, to: string, x0: number, y0: number, x1: number, y1: number, strand: number): Path => {
  const random = createRandom(`link ${from} ${to} ${strand}`);
  const [dx, dy] = [x1 - x0, y1 - y0];
  const direct = Math.hypot(dx, dy);
  const steps = Math.min(44, Math.max(10, Math.round(direct / 13)));
  const [bend1, bend2] = [range(random, -0.24, 0.24), range(random, -0.24, 0.24)];
  const wave = Math.min(11, direct * 0.022);
  const waves = [2, 3, 5].map(count => ({ count, size: (wave * range(random, -1, 1)) / Math.sqrt(count / 2) }));
  const points = new Float32Array(2 * (steps + 1));
  const distances = new Float32Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    // A cubic curve in the frame of the straight line: `along` it and to the `side` of it.
    const along = 3 * u * u * t * 0.3 + 3 * u * t * t * 0.7 + t * t * t;
    let side = 3 * u * u * t * bend1 + 3 * u * t * t * bend2;
    if (direct > 0) for (const { count, size } of waves) side += (Math.sin(Math.PI * count * t) * size) / direct;
    points[2 * i] = x0 + dx * along - dy * side;
    points[2 * i + 1] = y0 + dy * along + dx * side;
    if (i) distances[i] = distances[i - 1]! + Math.hypot(points[2 * i]! - points[2 * i - 2]!, points[2 * i + 1]! - points[2 * i - 1]!);
  }
  return { points, distances, length: distances[steps]! };
};

interface Branch {
  x: number;
  y: number;
  angle: number;
  /** World units left to grow. */
  reach: number;
  width: number;
  light: number;
  generation: number;
}

/**
 * Dendrites: a few straight runs with sudden kinks, thinning out, and a small crumpled knot of threads
 * where some of them end. `detail` from 0 to 1 leaves out what is too small to see in a big graph.
 */
const growDendrites = (lines: LineBuffer, node: PreparedNode, owner: number, x: number, y: number, color: Rgb, detail: number): void => {
  const random = createRandom(`dendrites ${node.id}`);
  const brightness = depthLight(node.depth);
  const count = node.isRoot ? 46 : Math.round(range(random, 5, 8) - (1 - detail) * 2);
  const turn = random() * Math.PI * 2;

  const crumple = (startX: number, startY: number, light: number): void => {
    const points: LinePoint[] = [];
    let [px, py, angle] = [startX, startY, random() * Math.PI * 2];
    const steps = 5 + Math.floor(random() * 7);
    for (let i = 0; i <= steps; i++) {
      points.push({ x: px, y: py, width: 1, alpha: light * (1 - (0.6 * i) / steps), color, depth: node.depth });
      angle += range(random, -2.4, 2.4);
      const step = range(random, 1.2, 3.8);
      [px, py] = [px + Math.cos(angle) * step, py + Math.sin(angle) * step];
    }
    lines.add(points, owner, owner);
  };

  const grow = ({ x: startX, y: startY, angle: startAngle, reach, width, light, generation }: Branch): void => {
    const points: LinePoint[] = [];
    let [px, py, angle, grown] = [startX, startY, startAngle, 0];
    const heading = startAngle;
    while (true) {
      const left = 1 - grown / reach;
      const fromBody = Math.hypot(px - x, py - y);
      // Branches flare where they leave the body, so node and thread read as one thing.
      const flare = generation ? 0 : Math.exp(-fromBody / (node.isRoot ? 30 : 8));
      points.push({
        x: px,
        y: py,
        width: width * (0.55 + 0.45 * left) + flare * (node.isRoot ? 2.4 : 3),
        alpha: light * Math.max(0, left) ** 0.62 * (node.isRoot ? 1 - flare * 0.5 : 1 + flare * 0.5),
        color,
        depth: node.depth,
      });
      if (left <= 0.02) break;
      const step = Math.min(reach - grown + 0.01, node.isRoot ? range(random, 12, 46) : range(random, 7, 25));
      const kink = random();
      angle += kink < 0.34 ? (random() < 0.5 ? -1 : 1) * range(random, 0.5, 1.2) : range(random, -0.26, 0.26);
      // Without a pull back to its first heading, a branch often curls around its own node.
      angle += (heading - angle) * 0.3;
      px += Math.cos(angle) * step;
      py += Math.sin(angle) * step;
      grown += step;
      if (generation < 2 && grown < reach * 0.92 && random() < (node.isRoot ? 0.2 : 0.3)) {
        const side = random() < 0.5 ? -1 : 1;
        grow({
          x: px,
          y: py,
          angle: angle + side * range(random, 0.45, 1.15),
          reach: (reach - grown) * range(random, 0.5, 0.95),
          width: width * 0.82,
          light: light * Math.max(0, 1 - grown / reach) ** 0.62 * 0.8,
          generation: generation + 1,
        });
      }
      if (detail > 0.6 && random() < (node.isRoot ? 0.05 : 0.11)) crumple(px, py, light * 0.95);
    }
    lines.add(points, owner, owner);
  };

  for (let i = 0; i < count; i++) {
    const angle = turn + ((i + range(random, -0.38, 0.38)) / count) * Math.PI * 2;
    grow({
      x,
      y,
      angle,
      reach: node.isRoot ? range(random, 130, 330) : range(random, 48, 128) * (0.8 + 0.35 * node.importance),
      width: node.isRoot ? 1.3 : 1.55,
      light: (node.isRoot ? 0.4 : 0.72) * brightness,
      generation: 0,
    });
  }
};

const addLink = (lines: LineBuffer, path: Path, a: PreparedNode, b: PreparedNode, colors: readonly [Rgb, Rgb], owners: readonly [number, number], strand: number, strength: number): void => {
  const light = (strand ? 0.17 : 0.4) * strength;
  // Light at one end is shared between the links that meet there, or a busy hub would burn out to white.
  const share = [a, b].map(({ degree }) => 1 / Math.sqrt(Math.max(1, degree / 5)));
  const last = path.distances.length - 1;
  const points = Array.from(path.distances, (distance, i): LinePoint => {
    const t = path.length ? distance / path.length : i / last;
    const near = Math.exp(-distance / 30) * share[0]!;
    const far = Math.exp(-(path.length - distance) / 30) * share[1]!;
    const depth = a.depth + (b.depth - a.depth) * t;
    return {
      x: path.points[2 * i]!,
      y: path.points[2 * i + 1]!,
      width: (strand ? 1.15 : 1.5) + (near + far) * (strand ? 2 : 5),
      alpha: light * (depthLight(depth) * (0.72 + 0.28 * Math.min(...share)) + (near + far) * 0.75),
      color: mixRgb(colors[0], colors[1], t),
      depth,
    };
  });
  lines.add(points, ...owners);
};

const scatterDust = (bounds: Bounds, graph: PreparedGraph, colors: readonly Rgb[]): Float32Array => {
  const random = createRandom('dust');
  const [width, height] = [bounds.maxX - bounds.minX + 900, bounds.maxY - bounds.minY + 700];
  const count = Math.min(900, Math.round((width * height) / 6500));
  const dust = new Float32Array(count * DOT_FLOATS);
  for (let i = 0; i < count; i++) {
    const large = random() < 0.035;
    const color = colors.length > 1 ? colors[1 + Math.floor(random() * (graph.nodes.length - 1))]! : (colors[0] ?? [0.4, 0.55, 0.8]);
    const light = large ? range(random, 0.05, 0.13) : 0.14 + 0.5 * random() ** 3;
    dust.set(
      [bounds.minX - 450 + random() * width, bounds.minY - 350 + random() * height, large ? range(random, 9, 17) : range(random, 1.1, 2.5), large ? 1 : 0, ...color, light, range(random, -2.4, 0.4)],
      i * DOT_FLOATS,
    );
  }
  return dust;
};

const findNebulas = ({ nodes }: PreparedGraph, positions: Float32Array, palette: Palette): Nebula[] => {
  const groups = new Map<string, number[]>();
  nodes.forEach(({ group, isRoot }, i) => {
    if (!isRoot) groups.set(group, [...(groups.get(group) ?? []), i]);
  });
  const clouds = [...groups]
    .sort(([, one], [, two]) => two.length - one.length)
    .map(([group, members]): Nebula => {
      const mean = (axis: 0 | 1): number => members.reduce((sum, i) => sum + positions[2 * i + axis]!, 0) / members.length;
      const [x, y] = [mean(0), mean(1)];
      const spread = Math.sqrt(members.reduce((sum, i) => sum + (positions[2 * i]! - x) ** 2 + (positions[2 * i + 1]! - y) ** 2, 0) / members.length);
      return { x, y, radius: Math.max(260, spread * 1.15), color: palette.group(group).nebula };
    });
  const root: Nebula[] = nodes[0]?.isRoot ? [{ x: positions[0]! + 40, y: positions[1]! + 90, radius: 330, color: palette.root.nebula }] : [];
  return [...root, ...clouds].slice(0, NEBULA_LIMIT);
};

/** Turns a graph with positions into everything the renderers draw. Pure: same input, same picture. */
export const buildScene = (graph: PreparedGraph, positions: Float32Array, palette: Palette): Scene => {
  const { nodes, edges } = graph;
  const paint = (node: PreparedNode): GroupColors => (node.isRoot ? palette.root : palette.group(node.group));
  const colors = nodes.map(node => paint(node).color);
  const bounds = boundsOf(positions);
  const lines = createLineBuffer(Math.max(64, nodes.length * 130));
  const detail = Math.min(1, Math.max(0, 1 - (nodes.length - 500) / 1500));

  // Threads add up their light. With many more links than nodes they would melt into one bright haze.
  const strength = Math.min(1, Math.sqrt((LINKS_PER_NODE * nodes.length) / Math.max(1, edges.length)));

  const paths = edges.map(({ a, b }) => {
    const [from, to] = [nodes[a]!, nodes[b]!];
    const place = [positions[2 * a]!, positions[2 * a + 1]!, positions[2 * b]!, positions[2 * b + 1]!] as const;
    const path = linkPath(from.id, to.id, ...place, 0);
    const strands = detail > 0.5 ? 2 : 1;
    for (let strand = 0; strand < strands; strand++) {
      addLink(lines, strand ? linkPath(from.id, to.id, ...place, strand) : path, from, to, [colors[a]!, colors[b]!], [a, b], strand, strength);
    }
    return path;
  });
  nodes.forEach((node, i) => growDendrites(lines, node, i, positions[2 * i]!, positions[2 * i + 1]!, colors[i]!, detail));

  const discs = new Float32Array(nodes.length * DOT_FLOATS);
  nodes.forEach((node, i) => {
    discs.set(
      [positions[2 * i]!, positions[2 * i + 1]!, node.radius, createRandom(`body ${node.id}`)(), ...colors[i]!, node.isRoot ? 1 : depthLight(node.depth), node.depth],
      i * DOT_FLOATS,
    );
  });
  return { lines, nodes: discs, dust: scatterDust(bounds, graph, colors), paths, colors, nebulas: findNebulas(graph, positions, palette), bounds };
};
