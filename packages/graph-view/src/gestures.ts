export type PointerKind = 'mouse' | 'touch' | 'pen';

export interface GestureHandlers {
  pan(dx: number, dy: number): void;
  /** `x`, `y` is the point between the fingers; `dx`, `dy` is how far that point moved. */
  pinch(x: number, y: number, factor: number, dx: number, dy: number): void;
  /** `count` is 2 for a double tap. */
  tap(x: number, y: number, kind: PointerKind, count: number): void;
  /** The last finger or button is up after a pan or a pinch. */
  end(): void;
}

export interface Gestures {
  down(id: number, x: number, y: number, kind: PointerKind, time: number): void;
  move(id: number, x: number, y: number): void;
  up(id: number, x: number, y: number, time: number): void;
  cancel(id: number): void;
}

/** A finger rolls a little on every tap; a mouse does not. */
const SLACK: Record<PointerKind, number> = { mouse: 4, pen: 6, touch: 10 };
const LONGEST_TAP_MS = 500;
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_REACH = 24;
/** Closer fingers than this make the ratio of two distances meaningless. */
const SMALLEST_SPAN = 12;

interface Pointer {
  x: number;
  y: number;
}

/** Tells taps, pans and pinches apart. Knows nothing of the DOM, so every case can be tested. */
export const createGestures = (handlers: GestureHandlers): Gestures => {
  const pointers = new Map<number, Pointer>();
  let press: { x: number; y: number; kind: PointerKind; time: number } | null = null;
  let moved = false;
  let lastTap: { x: number; y: number; time: number; count: number } | null = null;

  const release = (id: number): void => {
    pointers.delete(id);
    if (pointers.size) return;
    press = null;
    if (moved) handlers.end();
    moved = false;
  };

  return {
    down: (id, x, y, kind, time) => {
      if (pointers.size >= 2) return;
      pointers.set(id, { x, y });
      if (pointers.size === 1) press = { x, y, kind, time };
      else {
        press = null;
        moved = true;
      }
    },
    move: (id, x, y) => {
      const pointer = pointers.get(id);
      if (!pointer) return;
      if (pointers.size === 1) {
        if (press && Math.hypot(x - press.x, y - press.y) <= SLACK[press.kind]) return;
        press = null;
        moved = true;
        const [dx, dy] = [x - pointer.x, y - pointer.y];
        pointers.set(id, { x, y });
        if (dx || dy) handlers.pan(dx, dy);
        return;
      }
      const other = [...pointers].find(([key]) => key !== id)![1];
      const span = (at: Pointer): number => Math.max(SMALLEST_SPAN, Math.hypot(at.x - other.x, at.y - other.y));
      const next = { x, y };
      pointers.set(id, next);
      handlers.pinch((x + other.x) / 2, (y + other.y) / 2, span(next) / span(pointer), (x - pointer.x) / 2, (y - pointer.y) / 2);
    },
    up: (id, x, y, time) => {
      if (!pointers.has(id)) return;
      if (press && time - press.time <= LONGEST_TAP_MS && Math.hypot(x - press.x, y - press.y) <= SLACK[press.kind]) {
        const repeated = lastTap && time - lastTap.time <= DOUBLE_TAP_MS && Math.hypot(press.x - lastTap.x, press.y - lastTap.y) <= DOUBLE_TAP_REACH;
        lastTap = { x: press.x, y: press.y, time, count: repeated && lastTap ? lastTap.count + 1 : 1 };
        handlers.tap(press.x, press.y, press.kind, lastTap.count);
      }
      release(id);
    },
    cancel: release,
  };
};

const LINE_PIXELS = 33;
const PAGE_PIXELS = 400;

/** Browsers report the wheel in pixels, lines or pages, and a trackpad pinch as a wheel with Ctrl and tiny steps. */
export const wheelFactor = (delta: number, mode: number, pinch: boolean): number => {
  const pixels = delta * (mode === 1 ? LINE_PIXELS : mode === 2 ? PAGE_PIXELS : 1);
  return Math.exp(-Math.min(240, Math.max(-240, pixels)) * (pinch ? 0.01 : 0.0016));
};
