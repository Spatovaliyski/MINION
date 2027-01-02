import * as React from 'react';

/** file: go to one by its name. find: search in all of them. */
export type FilesKey = 'file' | 'find';

export interface ShortcutsApi {
  showHelp: () => void;
  /** Who has files on screen gets their keys, until null. */
  takeFileKeys: (take: ((key: FilesKey) => void) | null) => void;
}

// Null outside the provider, where there are no shortcuts to show.
export const ShortcutsContext = React.createContext<ShortcutsApi | null>(null);

/** For what opens with the mouse what a key opens. The provider is components/Shortcuts. */
export const useShortcuts = (): ShortcutsApi | null => React.useContext(ShortcutsContext);
