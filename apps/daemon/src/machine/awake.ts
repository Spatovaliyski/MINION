import type { Core } from '../core.ts';

/** Keeps the computer awake while agents run or it works for another one, unless the owner switched that off. */
export const createAwake = ({ store, platform }: Core) => {
  let release: (() => void) | null = null;
  const counts = { agents: 0, lent: 0 };
  return {
    update: (running: Partial<typeof counts> = {}): void => {
      Object.assign(counts, running);
      const wanted = counts.agents + counts.lent > 0 && store.read.settings().general.keepAwake;
      if (wanted === (release !== null)) return;
      if (wanted) release = platform.keepAwake();
      else {
        release?.();
        release = null;
      }
    },
  };
};
