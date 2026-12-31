import type { ContextPart, ContextUse } from '@orc/contracts';

/** From here on the meter warns. Measured against where the conversation is summarized, when that is known. */
const NEARLY_FULL = 0.9;

/** Null while a number is missing: it would have to be made up. */
export const shareOf = ({ used, window }: ContextUse): number | null => (used === null || window === null ? null : Math.min(100, Math.floor((used / window) * 100)));

export const isNearlyFull = ({ used, window, compactAt }: ContextUse): boolean => {
  const room = compactAt ?? window;
  return used !== null && room !== null && used >= room * NEARLY_FULL;
};

const sumOf = (parts: readonly ContextPart[]): number => parts.reduce((sum, { size }) => sum + size, 0);

export interface ContextGroups {
  /** What takes room, the largest first. */
  used: ContextPart[];
  /** What is left, and the end of it that is kept for summarizing. */
  room: ContextPart[];
  /** In no total. */
  deferred: ContextPart[];
  /** What `used` adds up to, which can differ from the total of the provider. */
  sum: number;
}

export const groupParts = (parts: readonly ContextPart[]): ContextGroups => {
  const of = (kind: ContextPart['kind']) => parts.filter(part => part.kind === kind);
  const used = of('used').toSorted((a, b) => b.size - a.size);
  return { used, room: [...of('free'), ...of('buffer')], deferred: of('deferred'), sum: sumOf(used) };
};

export interface Slice {
  part: ContextPart;
  /** Both in percent of the bar. */
  start: number;
  width: number;
}

/** The parts side by side, in their order. Never past the end, also when they add up to more than the window. */
export const slicesOf = (parts: readonly ContextPart[], window: number): Slice[] => {
  const whole = Math.max(window, sumOf(parts));
  let before = 0;
  return parts.map(part => {
    const start = (before / whole) * 100;
    before += part.size;
    return { part, start, width: (part.size / whole) * 100 };
  });
};
