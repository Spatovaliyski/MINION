import * as React from 'react';

/**
 * The only place the app calls `setInterval`: clears on unmount and always
 * runs the latest callback without restarting the timer.
 */
export function useInterval(callback: () => void | Promise<void>, delay: number) {
  const savedCallback = React.useRef<() => void | Promise<void>>();

  React.useEffect(() => {
    savedCallback.current = callback;
  });

  React.useEffect(() => {
    const id = setInterval(() => savedCallback.current(), delay);
    return () => clearInterval(id);
  }, [delay]);
}
