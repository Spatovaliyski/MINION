import * as React from 'react';

const read = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** A choice of this browser's look, such as the tab of a panel. Survives reloads. Null before the first choice, and setting null forgets it. */
export function useStoredText(key: string): readonly [string | null, (value: string | null) => void] {
  const [value, setValue] = React.useState(() => read(key));

  const set = React.useCallback(
    (next: string | null) => {
      try {
        if (next === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, next);
      } catch {
        // Private-mode browsers reject writes; the choice still holds while the page is open.
      }
      setValue(next);
    },
    [key],
  );

  return [value, set];
}
