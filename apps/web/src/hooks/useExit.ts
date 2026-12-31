import * as React from 'react';

/**
 * For something that has to stay in the page while it animates out. Calls `onExited` once the
 * CSS transitions that leaving started on `ref` are over, and at once where nothing animates.
 * Not called if `isLeaving` turns false before that.
 */
export function useExit(ref: React.RefObject<Element | null>, isLeaving: boolean, onExited: () => void) {
  // Kept in a ref, so a new callback on each render doesn't start the wait over.
  const latest = React.useRef(onExited);
  React.useLayoutEffect(() => {
    latest.current = onExited;
  });

  React.useLayoutEffect(() => {
    if (!isLeaving) return;
    // Asking brings the styles up to date, so transitions that have just started are among them.
    const running = ref.current?.getAnimations?.() ?? [];
    if (running.length === 0) return latest.current();
    let cancelled = false;
    // Settled, not fulfilled: one that is cut short has finished leaving too.
    void Promise.allSettled(running.map(animation => animation.finished)).then(() => {
      if (!cancelled) latest.current();
    });
    return () => {
      cancelled = true;
    };
  }, [isLeaving, ref]);
}
