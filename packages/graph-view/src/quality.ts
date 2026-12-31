const STEPS = [1, 0.75, 0.5] as const;
const SLOW_MS = 28;
const WINDOW = 45;
/** Longer gaps are a hidden tab or a busy page, not a slow drawing. */
const GAP_MS = 400;

/**
 * Lowers the number of pixels on a graphics card that cannot keep up, one step at a time. If a step does not
 * make frames clearly faster, pixels were not the problem: it goes back to sharp and stops trying.
 */
export const createQuality = () => {
  let level = 0;
  let settled = false;
  let before = 0;
  let times: number[] = [];
  return {
    scale: (): number => STEPS[level]!,
    /** Takes the time since the last frame of an unbroken run. */
    frame: (ms: number): void => {
      if (settled || ms > GAP_MS) return;
      times.push(ms);
      if (times.length < WINDOW) return;
      const middle = times.sort((a, b) => a - b)[WINDOW >> 1]!;
      times = [];
      if (before && middle > before * 0.85) {
        level = 0;
        settled = true;
      } else if (middle > SLOW_MS && level < STEPS.length - 1) {
        before = middle;
        level++;
      } else before = 0;
    },
  };
};
