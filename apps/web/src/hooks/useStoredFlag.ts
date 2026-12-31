import * as React from 'react';

const read = (key: string, fallback: boolean) => {
  try {
    const stored = window.localStorage.getItem(key);
    return stored === null ? fallback : stored === 'true';
  } catch {
    return fallback;
  }
};

/** A yes or no of this browser's look, such as a column that is folded away. Survives reloads. */
export function useStoredFlag(key: string, fallback: boolean): readonly [boolean, (value: boolean) => void] {
  const [stored, setStored] = React.useState(() => ({ key, value: read(key, fallback) }));
  // Adjusted during render, so another key never shows the value of the last one.
  if (stored.key !== key) setStored({ key, value: read(key, fallback) });

  const set = React.useCallback(
    (value: boolean) => {
      try {
        window.localStorage.setItem(key, String(value));
      } catch {
        // Private-mode browsers reject writes; the choice still holds while the page is open.
      }
      setStored({ key, value });
    },
    [key],
  );

  return [stored.value, set];
}
