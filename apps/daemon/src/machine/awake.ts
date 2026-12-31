import type { Core } from '../core.ts';

/** Keeps the computer awake while agents run, unless the owner switched that off. */
export const createAwake = ({ store, platform }: Core) => {
  let release: (() => void) | null = null;
  return {
    update: (running: number): void => {
      const wanted = running > 0 && store.read.settings().general.keepAwake;
      if (wanted === (release !== null)) return;
      if (wanted) release = platform.keepAwake();
      else {
        release?.();
        release = null;
      }
    },
  };
};
