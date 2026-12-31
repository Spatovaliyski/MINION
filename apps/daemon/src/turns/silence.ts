import type { Ms } from '@orc/contracts';

/** The clock advances in steps, so that a computer that slept adds one step at most and not the whole night. */
const STEPS = 30;

export interface Silence {
  /** A sign of life. The clock starts again. */
  heard(): void;
  /** Something is open that may take its time. The clock stands still until the returned function is called. */
  hold(): () => void;
  stop(): void;
}

/** Calls `onSilent` once when nothing was heard for `afterMs`, not counting the time something was open. */
export const watchSilence = (afterMs: Ms, onSilent: () => void): Silence => {
  let steps = 0;
  const open = new Set<symbol>();
  const timer = setInterval(() => {
    if (open.size > 0 || ++steps < STEPS) return;
    clearInterval(timer);
    onSilent();
  }, afterMs / STEPS);
  timer.unref();
  const heard = () => void (steps = 0);

  return {
    heard,
    hold: () => {
      const one = Symbol();
      open.add(one);
      return () => {
        // The provider has to do something with the answer first.
        if (open.delete(one)) heard();
      };
    },
    stop: () => clearInterval(timer),
  };
};
