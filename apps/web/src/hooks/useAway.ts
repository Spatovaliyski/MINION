import type { Away, Id, Ms } from '@orc/contracts';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** Whoever comes back sooner has missed nothing that they wouldn't find by themselves. */
export const AWAY_MS = 30 * 60_000;
const NOTE_MS = 60_000;
const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'wheel'] as const;
const keyOf = (projectId: Id) => `minion.seen.${projectId}`;

/** When the owner was last at this project in this browser. Null before the first time. */
const readSeen = (projectId: Id): Ms | null => {
  try {
    const value = Number(window.localStorage.getItem(keyOf(projectId)) ?? Number.NaN);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
};
const noteSeen = (projectId: Id) => {
  try {
    window.localStorage.setItem(keyOf(projectId), String(Date.now()));
  } catch {
    // Without storage there is simply no list after a break.
  }
};

/**
 * What went on in a project without the owner, from the last time they did something here until they came back. Stays until `dismiss`,
 * also over a reload. Null while there is nothing to tell. A failure is silent: nothing is lost, and the next visit asks again.
 */
export const useAway: (projectId: Id) => { away: Away | null; dismiss: () => void } = projectId => {
  const [service] = React.useState(() => new ProjectsService());
  const [found, setFound] = React.useState<{ projectId: Id; away: Away } | null>(null);
  const isOpen = found?.projectId === projectId;

  React.useEffect(() => {
    if (isOpen) return;
    let on = true;
    let isAsking = false;
    let notedAt = 0;
    const note = () => {
      const now = Date.now();
      if (isAsking || now - notedAt < NOTE_MS) return;
      notedAt = now;
      const seen = readSeen(projectId);
      if (seen === null || now - seen < AWAY_MS) return noteSeen(projectId);
      isAsking = true;
      service
        .away(projectId, seen)
        .then(away => {
          if (!on) return;
          if (away.count === 0) noteSeen(projectId);
          else setFound({ projectId, away });
        })
        .catch(() => undefined)
        .finally(() => {
          isAsking = false;
        });
    };
    // Whoever has just opened the page is there. One that loads in the background isn't looked at.
    if (document.visibilityState === 'visible') note();
    INPUTS.forEach(type => window.addEventListener(type, note, { capture: true, passive: true }));
    return () => {
      on = false;
      INPUTS.forEach(type => window.removeEventListener(type, note, { capture: true }));
    };
  }, [projectId, isOpen, service]);

  const dismiss = React.useCallback(() => {
    noteSeen(projectId);
    setFound(null);
  }, [projectId]);

  return { away: isOpen ? found.away : null, dismiss };
};
