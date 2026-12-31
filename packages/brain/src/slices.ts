/**
 * Long work is written as generators that yield between small steps. `runSliced` lets the
 * event loop turn whenever a slice is used up; `runNow` is for tests and small inputs.
 */
export type Steps<T> = Generator<void, T, void>;

export interface Slicer {
  /** True once the current slice is used up. */
  expired(): boolean;
  /** Lets timers, sockets and file reads run, then starts a new slice. */
  pause(): Promise<void>;
}

export const DEFAULT_SLICE_MS = 8;

export function createSlicer(sliceMs = DEFAULT_SLICE_MS, signal?: AbortSignal, onPause?: () => void): Slicer {
  let end = performance.now() + sliceMs;
  let pausing: Promise<void> | null = null;
  const turn = async (): Promise<void> => {
    onPause?.();
    // Not a promise or microtask: those run before the event loop gets a turn.
    await new Promise<void>(resolve => setImmediate(resolve));
    pausing = null;
    signal?.throwIfAborted();
    end = performance.now() + sliceMs;
  };
  return {
    expired: () => performance.now() >= end,
    // Shared by everything that waits. With a turn for each, they would run one after another
    // in the same phase of the event loop and block it together.
    pause: () => (pausing ??= turn()),
  };
}

export async function runSliced<T>(steps: Steps<T>, slicer: Slicer = createSlicer()): Promise<T> {
  try {
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
      if (slicer.expired()) await slicer.pause();
    }
  } finally {
    // After an abort this lets the generator clean up.
    steps.return(undefined as T);
  }
}

export function runNow<T>(steps: Steps<T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
