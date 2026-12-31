import * as React from 'react';

/**
 * The only place the app calls `setInterval`: clears on unmount and always runs the latest
 * callback without restarting the timer. A null delay pauses it.
 */
export function useInterval(callback: () => void | Promise<void>, delay: number | null) {
  const savedCallback = React.useRef(callback);

  React.useEffect(() => {
    savedCallback.current = callback;
  });

  React.useEffect(() => {
    if (delay === null) return;
    const id = setInterval(() => void savedCallback.current(), delay);
    return () => clearInterval(id);
  }, [delay]);
}
