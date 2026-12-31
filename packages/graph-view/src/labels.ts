import type { Size } from './camera.ts';
import type { OverlayBox } from './types.ts';

export type LabelSide = 'below' | 'above' | 'right' | 'left';

export interface LabelRequest {
  index: number;
  /** Middle of the node on the screen. */
  x: number;
  y: number;
  /** Distance from the middle of the node to the label. */
  gap: number;
  width: number;
  height: number;
  /** Where the label was last time. */
  side?: LabelSide | undefined;
  /** For the root and for the node the user points at or has chosen: may cover other nodes and ignores the limit. */
  force?: boolean;
  /** May cover the bodies of other nodes, but still has to fit between the labels. */
  cover?: boolean;
}

export interface PlacedLabel {
  index: number;
  side: LabelSide;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Disc {
  index: number;
  x: number;
  y: number;
  radius: number;
}

const SIDES: readonly LabelSide[] = ['below', 'above', 'right', 'left'];
const EDGE = 6;
const GAP_X = 6;
const GAP_Y = 4;
const CELL = 64;

/**
 * Pixels between neighbours, in a square around each node. With less than `CROWDED` only the leading labels are
 * shown, because the rest would find room only around the rim. From `ROOMY` on, every label may show that fits.
 */
const CROWDED = 40;
const ROOMY = 68;
/** More read as a wall of text, however large the screen is. */
const MOST = 70;
/** Any fainter, and the text would no longer be readable on the dark ground. */
const FAINTEST = 0.68;

export interface LabelLimits {
  all: number;
  /** These may cover small nodes: in a crowd the busiest nodes are exactly the ones with no free space beside them. */
  leading: number;
}

export const labelLimits = ({ width, height }: Size, visibleNodes: number): LabelLimits => {
  const area = width * height;
  const leading = Math.min(28, Math.max(5, Math.round(area / 80_000)));
  const most = Math.min(MOST, Math.max(6, Math.round(area / 13_000)));
  const room = Math.sqrt(area / Math.max(1, visibleNodes));
  const share = Math.min(1, Math.max(0, (room - CROWDED) / (ROOMY - CROWDED)));
  return { all: Math.round(leading + (most - leading) * share), leading };
};

/** Many equal labels hide what matters, so after the leading ones each is a little fainter than the one before. */
export const labelStrength = (rank: number, { all, leading }: LabelLimits): number =>
  1 - (1 - FAINTEST) * Math.min(1, Math.max(0, (rank + 1 - leading) / Math.max(1, all - leading)));

export const sidePosition = (side: LabelSide, x: number, y: number, gap: number, width: number, height: number): [number, number] => {
  if (side === 'below') return [x - width / 2, y + gap];
  if (side === 'above') return [x - width / 2, y - gap - height];
  if (side === 'right') return [x + gap, y - height / 2];
  return [x - gap - width, y - height / 2];
};

/** Greedy: requests come in order of importance, and each takes the first free side of its node. Nothing goes under `overlays`. */
export const placeLabels = (requests: readonly LabelRequest[], view: Size, discs: readonly Disc[], limit: number, overlays: readonly OverlayBox[] = []): PlacedLabel[] => {
  type Box = readonly [left: number, top: number, right: number, bottom: number, owner: number];
  const cells = new Map<number, Box[]>();
  const visit = (box: Box, action: (key: number) => boolean | void): boolean => {
    for (let column = Math.floor(box[0] / CELL); column <= Math.floor(box[2] / CELL); column++) {
      for (let row = Math.floor(box[1] / CELL); row <= Math.floor(box[3] / CELL); row++) if (action(column * 8192 + row)) return true;
    }
    return false;
  };
  const add = (box: Box): void => {
    visit(box, key => {
      const cell = cells.get(key);
      if (cell) cell.push(box);
      else cells.set(key, [box]);
    });
  };
  const isTaken = (box: Box, owner: number, ignoreDiscs: boolean): boolean =>
    visit(box, key =>
      cells.get(key)?.some(other => {
        // Owner is -1 for a label, and the number of the node for a disc.
        if (other[4] >= 0 && (ignoreDiscs || other[4] === owner)) return false;
        return box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1];
      }),
    );

  for (const { index, x, y, radius } of discs) {
    if (x > -radius && y > -radius && x < view.width + radius && y < view.height + radius) add([x - radius, y - radius, x + radius, y + radius, index]);
  }
  for (const { left, top, width, height } of overlays) add([left, top, left + width, top + height, -1]);
  const isCovered = (x: number, y: number): boolean =>
    overlays.some(({ left, top, width, height }) => x > left && y > top && x < left + width && y < top + height);
  const placed: PlacedLabel[] = [];
  for (const { index, x, y, gap, width, height, side: before, force = false, cover = false } of requests) {
    if (!force && placed.length >= limit) continue;
    if (x < 0 || y < 0 || x > view.width || y > view.height || isCovered(x, y)) continue;
    const sides = before ? [before, ...SIDES.filter(side => side !== before)] : SIDES;
    for (const side of sides) {
      const [left, top] = sidePosition(side, x, y, gap, width, height);
      if (left < EDGE || top < EDGE || left + width > view.width - EDGE || top + height > view.height - EDGE) continue;
      if (isTaken([left - GAP_X, top - GAP_Y, left + width + GAP_X, top + height + GAP_Y, -1], index, force || cover)) continue;
      add([left, top, left + width, top + height, -1]);
      // Labels that may cover bodies still leave the ones alone whose label is already there.
      const reach = gap * 0.6;
      add([x - reach, y - reach, x + reach, y + reach, -1]);
      placed.push({ index, side, x: left, y: top, width, height });
      break;
    }
  }
  return placed;
};
