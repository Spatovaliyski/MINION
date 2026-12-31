import { mixRgb } from './color.ts';
import type { PreparedGraph } from './graph.ts';
import { createLineBuffer, type LinePoint } from './lines.ts';
import type { Palette } from './palette.ts';
import { DOT_FLOATS, pointAlong, type Scene } from './scene.ts';
import { SPARK_LIMIT, type Spark } from './sparks.ts';

const TAIL_STEPS = 12;
const LONGEST_TAIL = 190;

const smooth = (value: number): number => {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
};

/** Shapes for the few moving sparks, written anew for each frame: a head, and a tail that lies exactly on its link. */
export const createSparkShapes = () => {
  const tails = createLineBuffer(SPARK_LIMIT * TAIL_STEPS);
  const heads = { data: new Float32Array(SPARK_LIMIT * DOT_FLOATS), count: 0 };
  return {
    tails,
    heads,
    update: (sparks: readonly Spark[], scene: Scene, { nodes, edges }: PreparedGraph, palette: Palette, light: Uint8Array): void => {
      tails.clear();
      heads.count = 0;
      for (const { link, distance, reverse } of sparks) {
        const path = scene.paths[link]!;
        const { a, b } = edges[link]!;
        const [start, end] = reverse ? [b, a] : [a, b];
        const place = (at: number) => pointAlong(path, reverse ? path.length - at : at);
        // It grows out of one node and sinks into the other, instead of popping up and vanishing.
        const strength = smooth(distance / 34) * smooth((path.length - distance) / 26);
        if (strength < 0.01) continue;
        const color = mixRgb(scene.colors[start]!, scene.colors[end]!, distance / Math.max(1, path.length));
        const depthAt = (at: number): number => {
          const t = place(at).t;
          return nodes[a]!.depth + (nodes[b]!.depth - nodes[a]!.depth) * t;
        };
        const tail = Math.min(LONGEST_TAIL, path.length * 0.42, distance);
        const points = Array.from({ length: TAIL_STEPS + 1 }, (_, i): LinePoint => {
          const share = i / TAIL_STEPS;
          const at = distance - tail * (1 - share);
          const { x, y } = place(at);
          return { x, y, width: 0.8 + 0.8 * share, alpha: strength * 0.9 * share ** 1.8, color: mixRgb(color, palette.spark, 0.1 + 0.8 * share ** 2), depth: depthAt(at) };
        });
        tails.add(points, start, end);
        const head = place(distance);
        const lit = Math.min(1, light[start]! / 100, light[end]! / 100);
        heads.data.set([head.x, head.y, 3.3, 2, ...mixRgb(color, palette.spark, 0.72), strength * lit, depthAt(distance)], heads.count * DOT_FLOATS);
        heads.count++;
      }
    },
  };
};
