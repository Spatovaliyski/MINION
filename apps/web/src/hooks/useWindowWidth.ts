import * as React from 'react';

const subscribe = (onChange: () => void) => {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
};

/** Follows the width of the window in pixels. Only for what a media query can't express. */
export const useWindowWidth = (): number => React.useSyncExternalStore(subscribe, () => window.innerWidth);
