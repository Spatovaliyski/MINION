import type { AgentAddress, Id } from '@orc/contracts';
import * as React from 'react';
import { desktopPreview } from 'utils/desktop';
import { freeRect } from 'utils/freeRect';
import cssClasses from './BrowserPanel.scss';

/** Nothing tells a page that a menu opened over one of its parts. */
const CHECK_MS = 100;

/**
 * The owner's app beside the chat. The desktop app draws it over this empty place, as a browser of its own that this page
 * can't see into. It lies over everything here, so it goes away while a menu or a dialog needs the room.
 */
export function BrowserPanel({ projectId, to }: BrowserPanel.Props) {
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const preview = desktopPreview();
    if (!preview) return;
    let last = '';
    const place = () => {
      const rect = ref.current && freeRect(ref.current);
      const next = JSON.stringify(rect);
      if (next === last) return;
      last = next;
      void preview.placePreview(rect && { projectId, to, ...rect });
    };
    place();
    const timer = setInterval(place, CHECK_MS);
    window.addEventListener('resize', place);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', place);
      void preview.placePreview(null);
    };
  }, [projectId, to]);

  return <div ref={ref} className={cssClasses.place} />;
}

export namespace BrowserPanel {
  export interface Props {
    projectId: Id;
    /** Whose message box gets what the owner marks there. */
    to: AgentAddress;
  }
}
