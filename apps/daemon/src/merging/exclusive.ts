export interface Exclusive {
  /** A merge has begun its gates. The answer ends that, and so does stopping it: one that never comes to its end must not keep the checks. */
  merging(signal: AbortSignal): () => void;
  /** Whether a check would have to wait now. */
  isTaken(): boolean;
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
    isTaken: () => merges.size > 0,
    merging: signal => {
      const { promise, resolve } = Promise.withResolvers<void>();
      merges.add(promise);
      const end = (): void => {
        signal.removeEventListener('abort', end);
        merges.delete(promise);
        resolve();
      };
      signal.addEventListener('abort', end, { once: true });
      return end;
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
