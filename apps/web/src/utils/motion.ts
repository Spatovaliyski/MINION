/** `system`: as the computer asks for it. The others count whatever it says. */
export const MOTIONS = ['system', 'on', 'off'] as const;
export type Motion = (typeof MOTIONS)[number];

const KEY = 'minion.motion';

export const storedMotion = (): Motion => {
  try {
    const stored = window.localStorage.getItem(KEY);
    return MOTIONS.find(motion => motion === stored) ?? 'system';
  } catch {
    return 'system';
  }
};

export const storeMotion = (motion: Motion): void => {
  try {
    window.localStorage.setItem(KEY, motion);
  } catch {
    // Private-mode browsers reject writes; the choice still holds while the page is open.
  }
};

/** `styles/global.scss` reads it from the page itself. */
export const applyMotion = (motion: Motion): void => {
  document.documentElement.dataset.motion = motion;
};
