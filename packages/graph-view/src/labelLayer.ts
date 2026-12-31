import type { Size } from './camera.ts';
import { toCss } from './color.ts';
import type { PreparedGraph } from './graph.ts';
import { labelLimits, labelStrength, placeLabels, sidePosition, type Disc, type LabelRequest, type LabelSide } from './labels.ts';
import type { Palette } from './palette.ts';
import type { OverlayBox } from './types.ts';

export interface LabelFrame {
  size: Size;
  pixelRatio: number;
  /** Screen position of node `i`. */
  at(i: number): { x: number; y: number };
  /** Radius of the body on the screen. */
  radius(i: number): number;
  /** One byte per node, 100 is normal. */
  light: Uint8Array;
  /** Must show, in this order. */
  focus: readonly number[];
  /** Nodes to prefer, such as search matches. */
  preferred: ReadonlySet<number> | null;
  visible: boolean;
  /** Where the page's own things lie on the map. No label goes there. */
  overlays: readonly OverlayBox[];
  /** Work out again which labels fit. Between two of those, labels only follow their nodes. */
  arrange: boolean;
  /** How far labels may fade in this frame, 0 to 1. */
  fade: number;
}

export interface LabelLayer {
  setGraph(graph: PreparedGraph, palette: Palette): void;
  /** True while labels are still fading, so the caller draws another frame. */
  draw(frame: LabelFrame): boolean;
  /** The node whose label lies under a point. */
  hit(x: number, y: number): number | null;
}

/** What a label looks like, apart from its place and light. */
interface Face {
  text: string;
  font: string;
  width: number;
  height: number;
  color: string;
  ground: string;
  border: string;
}

const LONGEST_LABEL = 30;
const PADDING = 8;

export const createLabelLayer = (canvas: HTMLCanvasElement): LabelLayer | null => {
  const context = canvas.getContext('2d');
  if (!context) return null;
  let graph: PreparedGraph | null = null;
  let palette: Palette | null = null;
  let order: number[] = [];
  let shown = new Map<number, { side: LabelSide; alpha: number; goal: number }>();
  let boxes: { index: number; x: number; y: number; width: number; height: number }[] = [];
  /** Made once per node, plain and focused: building texts and colours for every label takes longer than drawing them. */
  const faces = new Map<string, Face>();

  const makeFace = (i: number, isFocused: boolean): Face => {
    const { label, isRoot, group } = graph!.nodes[i]!;
    const { root, labelBackground, labelBorder, fontFamily, group: colorsOf } = palette!;
    const colors = isRoot ? root : colorsOf(group);
    const letters = [...label];
    const text = isFocused || letters.length <= LONGEST_LABEL ? label : `${letters.slice(0, LONGEST_LABEL - 1).join('').trimEnd()}\u2026`;
    const font = `${isRoot ? '600 13px' : '500 12px'} ${fontFamily}`;
    context.font = font;
    return {
      text,
      font,
      width: Math.ceil(context.measureText(text).width) + 2 * PADDING + (isRoot ? 4 : 0),
      height: isRoot ? 26 : 24,
      color: toCss(isFocused ? root.label : colors.label),
      ground: toCss(labelBackground, isFocused ? Math.max(0.92, labelBackground[3]) : labelBackground[3]),
      border: isFocused ? toCss(colors.color, 0.75) : toCss(labelBorder, labelBorder[3]),
    };
  };
  const faceOf = (i: number, isFocused: boolean): Face => {
    const key = `${i} ${isFocused}`;
    let face = faces.get(key);
    if (!face) faces.set(key, (face = makeFace(i, isFocused)));
    return face;
  };
  // Bodies reach further than their radius: the root has petals, the others spikes.
  const gap = (i: number, radius: number): number => radius * (graph!.nodes[i]!.isRoot ? 1.75 : 1.35) + 7;

  return {
    setGraph: (nextGraph, nextPalette) => {
      const sides = new Map([...shown].map(([i, state]) => [graph!.nodes[i]!.id, state]));
      graph = nextGraph;
      palette = nextPalette;
      // Also called when a web font arrives, which has other widths.
      faces.clear();
      shown = new Map([...sides].flatMap(([id, state]) => (nextGraph.index.has(id) ? [[nextGraph.index.get(id)!, state] as const] : [])));
      order = graph.nodes.map((_, i) => i).sort((a, b) => nextGraph.nodes[b]!.importance - nextGraph.nodes[a]!.importance || a - b);
    },
    draw: ({ size, pixelRatio, at, radius, light, focus, preferred, visible, overlays, arrange, fade }) => {
      const [w, h] = [Math.max(1, Math.round(size.width * pixelRatio)), Math.max(1, Math.round(size.height * pixelRatio))];
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, size.width, size.height);
      boxes = [];
      if (!graph || !palette) return false;
      const focused = new Set(focus);

      if (arrange) {
        const forced = [...focused, ...(graph.nodes[0]?.isRoot && !focused.has(0) ? [0] : [])];
        const rest = order.filter(i => !focused.has(i) && !(i === 0 && graph!.nodes[0]!.isRoot));
        const sorted = preferred ? [...rest.filter(i => preferred.has(i)), ...rest.filter(i => !preferred.has(i) && light[i]! > 60)] : rest;
        const candidates = visible ? [...forced, ...sorted] : [...focused];
        const requests: LabelRequest[] = [];
        const discs = graph.nodes
          .map((_, i): Disc => ({ index: i, ...at(i), radius: radius(i) * 0.9 }))
          .filter(({ x, y }) => x >= 0 && y >= 0 && x <= size.width && y <= size.height);
        const limits = labelLimits(size, discs.length);
        for (const i of candidates) {
          const { x, y } = at(i);
          if (x < 0 || y < 0 || x > size.width || y > size.height) continue;
          const { width, height } = faceOf(i, focused.has(i));
          requests.push({ index: i, x, y, gap: gap(i, radius(i)), width, height, side: shown.get(i)?.side, force: focused.has(i) || graph.nodes[i]!.isRoot, cover: requests.length < limits.leading });
        }
        for (const state of shown.values()) state.goal = 0;
        placeLabels(requests, size, discs, limits.all, overlays).forEach(({ index, side }, rank) => {
          shown.set(index, { side, alpha: shown.get(index)?.alpha ?? 0, goal: preferred?.has(index) ? 1 : labelStrength(rank, limits) });
        });
      }

      let moving = false;
      context.textBaseline = 'middle';
      // The focused label last, so it lies on top.
      const queue = [...shown].sort(([a], [b]) => Number(focused.has(a)) - Number(focused.has(b)) || b - a);
      for (const [i, state] of queue) {
        const { goal } = state;
        state.alpha += Math.min(fade, Math.max(-fade, goal - state.alpha));
        if (state.alpha !== goal) moving = true;
        if (state.alpha <= 0) {
          if (goal === 0) shown.delete(i);
          continue;
        }
        const node = graph.nodes[i]!;
        const { x, y } = at(i);
        const { text, font, width, height, color, ground, border } = faceOf(i, focused.has(i));
        const [left, top] = sidePosition(state.side, x, y, gap(i, radius(i)), width, height).map(Math.round) as [number, number];
        if (goal > 0) boxes.push({ index: i, x: left, y: top, width, height });
        context.globalAlpha = state.alpha * Math.max(0.45, Math.min(1, light[i]! / 100));
        context.beginPath();
        context.roundRect(left + 0.5, top + 0.5, width - 1, height - 1, 6);
        context.fillStyle = ground;
        context.fill();
        context.strokeStyle = border;
        context.lineWidth = 1;
        context.stroke();
        context.font = font;
        context.fillStyle = color;
        context.fillText(text, left + PADDING + (node.isRoot ? 2 : 0), top + height / 2 + 0.5);
      }
      context.globalAlpha = 1;
      return moving;
    },
    hit: (x, y) => boxes.find(box => x >= box.x && y >= box.y && x <= box.x + box.width && y <= box.y + box.height)?.index ?? null,
  };
};
