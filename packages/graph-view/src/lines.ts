import type { Rgb } from './color.ts';

/**
 * One line segment for the graphics card, 44 bytes:
 *  0 x0 y0 x1 y1   float32
 * 16 nx0 ny0 nx1 ny1   int16, half of the joint direction at each end
 * 24 width0 width1 alpha0 alpha1   uint16, widths in sixteenths of the full range
 * 32 r g b -   uint8
 * 36 depth0 depth1   int16
 * 40 owner a, owner b   uint16, the nodes whose brightness the line follows
 */
export const LINE_STRIDE = 44;
const WIDEST = 16;
/** Joints are cut here, or a sharp turn would become a long spike. */
const LONGEST_JOINT = 1.7;

export interface LinePoint {
  x: number;
  y: number;
  width: number;
  alpha: number;
  color: Rgb;
  depth: number;
}

export interface LineSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  nx0: number;
  ny0: number;
  nx1: number;
  ny1: number;
  width0: number;
  width1: number;
  alpha0: number;
  alpha1: number;
  color: Rgb;
  depth0: number;
  depth1: number;
  a: number;
  b: number;
}

export interface LineBuffer {
  readonly count: number;
  readonly data: ArrayBuffer;
  /** Draws a line through the points, fading and tapering between them. */
  add(points: readonly LinePoint[], ownerA: number, ownerB: number): void;
  clear(): void;
}

const unsigned = (value: number): number => Math.round(Math.min(1, Math.max(0, value)) * 65535);
const signed = (value: number): number => Math.round(Math.min(1, Math.max(-1, value)) * 32767);

export const createLineBuffer = (capacity = 1024): LineBuffer => {
  let data = new ArrayBuffer(capacity * LINE_STRIDE);
  let [floats, shorts, words, bytes] = [new Float32Array(data), new Int16Array(data), new Uint16Array(data), new Uint8Array(data)];
  let count = 0;

  const reserve = (extra: number): void => {
    const needed = (count + extra) * LINE_STRIDE;
    if (needed <= data.byteLength) return;
    const larger = new ArrayBuffer(Math.max(needed, data.byteLength * 2));
    new Uint8Array(larger).set(bytes);
    data = larger;
    [floats, shorts, words, bytes] = [new Float32Array(data), new Int16Array(data), new Uint16Array(data), new Uint8Array(data)];
  };

  return {
    get count() {
      return count;
    },
    get data() {
      return data;
    },
    clear: () => {
      count = 0;
    },
    // Runs a few hundred thousand times for a big graph, so it writes numbers one by one and makes no arrays.
    add: (input, ownerA, ownerB) => {
      reserve(input.length);
      let from: LinePoint | null = null;
      let [dirX, dirY, jointX, jointY] = [0, 0, 0, 0];
      const first = count;
      for (const to of input) {
        if (!from) {
          from = to;
          continue;
        }
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (length < 1e-4) continue;
        const nextX = (to.x - from.x) / length;
        const nextY = (to.y - from.y) / length;
        if (count === first) {
          jointX = -nextY;
          jointY = nextX;
        } else {
          // Both segments at a joint use this one direction, so they meet edge to edge. Overlapping ends
          // would be added together and show as a row of bright dots.
          const size = Math.hypot(dirX + nextX, dirY + nextY);
          if (size < 0.05) {
            jointX = -dirY;
            jointY = dirX;
          } else {
            const tangentX = (dirX + nextX) / size;
            const tangentY = (dirY + nextY) / size;
            const stretch = Math.min(LONGEST_JOINT, 1 / Math.max(1e-3, tangentX * dirX + tangentY * dirY));
            jointX = -tangentY * stretch;
            jointY = tangentX * stretch;
          }
          const before = ((count - 1) * LINE_STRIDE) / 2;
          shorts[before + 10] = signed(jointX / 2);
          shorts[before + 11] = signed(jointY / 2);
        }
        const at = count * LINE_STRIDE;
        const float = at / 4;
        const word = at / 2;
        floats[float] = from.x;
        floats[float + 1] = from.y;
        floats[float + 2] = to.x;
        floats[float + 3] = to.y;
        shorts[word + 8] = signed(jointX / 2);
        shorts[word + 9] = signed(jointY / 2);
        // The end of the line, unless another segment follows and corrects it.
        shorts[word + 10] = signed(-nextY / 2);
        shorts[word + 11] = signed(nextX / 2);
        words[word + 12] = unsigned(from.width / WIDEST);
        words[word + 13] = unsigned(to.width / WIDEST);
        words[word + 14] = unsigned(from.alpha);
        words[word + 15] = unsigned(to.alpha);
        for (let c = 0; c < 3; c++) bytes[at + 32 + c] = unsigned((from.color[c]! + to.color[c]!) / 2) / 257;
        shorts[word + 18] = signed(from.depth);
        shorts[word + 19] = signed(to.depth);
        words[word + 20] = ownerA;
        words[word + 21] = ownerB;
        count++;
        dirX = nextX;
        dirY = nextY;
        from = to;
      }
    },
  };
};

/** Reads segments back, for the still drawing and for tests. */
export function* readLines({ count, data }: Pick<LineBuffer, 'count' | 'data'>): Generator<LineSegment> {
  const [floats, shorts, words, bytes] = [new Float32Array(data), new Int16Array(data), new Uint16Array(data), new Uint8Array(data)];
  for (let i = 0; i < count; i++) {
    const at = i * LINE_STRIDE;
    const float = (k: number): number => floats[at / 4 + k]!;
    const short = (k: number): number => shorts[at / 2 + k]! / 32767;
    const word = (k: number): number => words[at / 2 + k]!;
    yield {
      x0: float(0),
      y0: float(1),
      x1: float(2),
      y1: float(3),
      nx0: short(8) * 2,
      ny0: short(9) * 2,
      nx1: short(10) * 2,
      ny1: short(11) * 2,
      width0: (word(12) / 65535) * WIDEST,
      width1: (word(13) / 65535) * WIDEST,
      alpha0: word(14) / 65535,
      alpha1: word(15) / 65535,
      color: [bytes[at + 32]! / 255, bytes[at + 33]! / 255, bytes[at + 34]! / 255],
      depth0: short(18),
      depth1: short(19),
      a: word(20),
      b: word(21),
    };
  }
}
