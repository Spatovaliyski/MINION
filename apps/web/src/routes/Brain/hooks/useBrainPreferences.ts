import * as React from 'react';

const STORAGE_KEY = 'minion.brain-preferences';

export interface BrainPreferences {
  view: 'map' | 'list';
  showLabels: boolean;
  paused: boolean;
  drift: boolean;
}

const DEFAULTS: BrainPreferences = { view: 'map', showLabels: true, paused: false, drift: false };

const read = (): BrainPreferences => {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<BrainPreferences>;
    return {
      view: saved.view === 'list' ? 'list' : 'map',
      showLabels: saved.showLabels !== false,
      paused: saved.paused === true,
      drift: saved.drift === true,
    };
  } catch {
    return DEFAULTS;
  }
};

/** How the owner likes to look at a brain. For all projects, and kept across reloads. */
export function useBrainPreferences() {
  const [preferences, setPreferences] = React.useState(read);

  const change = (part: Partial<BrainPreferences>) => {
    const next = { ...preferences, ...part };
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private-mode browsers reject writes; the choice still holds for this visit.
    }
    setPreferences(next);
  };

  return { ...preferences, change };
}
