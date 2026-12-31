import * as React from 'react';

// Namespaced so it can't collide with another app on the same origin.
const STORAGE_KEY = '{{appId}}.__name-kebab__';

const read = () => {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch (error) {
    return false;
  }
};

const persist = (value: boolean) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch (error) {
    // Private-mode browsers reject writes; the state still works in-session.
  }
};

/**
 * <What UI state this is and why it survives reloads.> Non-sensitive
 * preferences only — never tokens or user data.
 */
export function use__Name__() {
  const [enabled, setEnabled] = React.useState(read);

  const toggle = React.useCallback(() => {
    setEnabled(current => {
      const next = !current;
      persist(next);
      return next;
    });
  }, []);

  return { enabled, toggle };
}
