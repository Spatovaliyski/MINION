import type { Core } from '../core.ts';

/**
 * Keeps the computer awake while agents run or it works for another one, and on mains power also while it only waits for work of a linked
 * computer. Unless the owner switched that off.
 */
export const createAwake = ({ store, platform }: Core) => {
  let held: { onlyOnMains: boolean; release(): void } | null = null;
  const now = { agents: 0, lent: 0, isLending: false };
  return {
    update: (change: Partial<typeof now> = {}): void => {
      Object.assign(now, change);
      const works = now.agents + now.lent > 0;
      const wanted = (works || now.isLending) && store.read.settings().general.keepAwake ? { onlyOnMains: !works } : null;
      if (wanted?.onlyOnMains === held?.onlyOnMains) return;
      const before = held;
      held = wanted && { ...wanted, release: platform.keepAwake(wanted) };
      before?.release();
    },
  };
};
