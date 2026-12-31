import * as React from 'react';

/** Shows one element on the whole screen. `toggle` is null where the browser can't, as on an iPhone. */
export function useFullscreen(target: React.RefObject<HTMLElement | null>): { isFullscreen: boolean; toggle: (() => void) | null } {
  const [isFullscreen, setIsFullscreen] = React.useState(false);

  React.useEffect(() => {
    // Escape and the browser's own button end it too, so the state follows the event.
    const onChange = () => setIsFullscreen(document.fullscreenElement !== null && document.fullscreenElement === target.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [target]);

  const toggle = () => {
    // Refused when the browser thinks nobody asked for it. Then nothing changes.
    void (isFullscreen ? document.exitFullscreen() : target.current?.requestFullscreen())?.catch(() => undefined);
  };
  return { isFullscreen, toggle: document.fullscreenEnabled ? toggle : null };
}
