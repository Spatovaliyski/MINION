import type { GraphView } from '@orc/graph-view';
import * as React from 'react';
import { overlaysOf } from '../overlays';

/** Tells the renderer what of the page lies over the map, and again when any of it changes its size. */
export const useOverlays = (view: GraphView | null, host: React.RefObject<HTMLElement | null>) => {
  const last = React.useRef<{ view: GraphView; text: string } | null>(null);

  // After every render: a panel or button that comes or goes is a render of the page around the map.
  React.useEffect(() => {
    if (!view) return;
    const tell = () => {
      const { elements, boxes } = overlaysOf(host.current!);
      const text = JSON.stringify(boxes);
      if (last.current?.view !== view || last.current.text !== text) view.setOverlays(boxes);
      last.current = { view, text };
      return elements;
    };
    const observer = new ResizeObserver(tell);
    for (const element of [host.current!, ...tell()]) observer.observe(element);
    return () => observer.disconnect();
  });
};
