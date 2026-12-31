export interface Exclusive {
  /** A merge has begun its gates. The answer ends that. */
  merging(): () => void;
  /** Waits for the merges that are under way now. */
  turn(signal: AbortSignal): Promise<void>;
}

/**
 * Exclusive gates run one at a time on this computer. A merge has several of them, and a first check could
 * slip in between each two, so a check lets the merges pass first. Only those that run already: later ones
 * don't count, so a check never waits for good.
 */
export const createExclusive = (): Exclusive => {
  const merges = new Set<Promise<void>>();
  return {
    merging: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      merges.add(promise);
      return () => {
        merges.delete(promise);
        resolve();
      };
    },
    turn: async signal => {
      if (merges.size === 0 || signal.aborted) return;
      const { promise: stopped, resolve } = Promise.withResolvers<void>();
      const stop = (): void => resolve();
      signal.addEventListener('abort', stop, { once: true });
      await Promise.race([Promise.all(merges), stopped]);
      signal.removeEventListener('abort', stop);
    },
  };
};
