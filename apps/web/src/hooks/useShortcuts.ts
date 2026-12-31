import * as React from 'react';

export interface ShortcutsApi {
  showHelp: () => void;
}

// Null outside the provider, where there are no shortcuts to show.
export const ShortcutsContext = React.createContext<ShortcutsApi | null>(null);

/** For what opens with the mouse what a key opens. The provider is components/Shortcuts. */
export const useShortcuts = (): ShortcutsApi | null => React.useContext(ShortcutsContext);
