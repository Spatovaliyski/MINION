// A hidden tab gets no animation frames, but its state must not pile up unapplied.
const HIDDEN_DELAY_MS = 1000;

/** Runs the callback before the next paint, or within a second in a hidden tab. Returns its cancel. */
export const nextFrame = (callback: () => void): (() => void) => {
  const cancel = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  const run = () => {
    cancel();
    callback();
  };
  const frame = requestAnimationFrame(run);
  const timer = setTimeout(run, HIDDEN_DELAY_MS);
  return cancel;
};
