import * as React from 'react';

/**
 * For the board. When the column for what waits for the owner goes while the focus is in it, the focus
 * follows its task to where that went, or else goes to the first thing on the board. The page would
 * otherwise drop it at its top.
 */
export function useKeptFocus(isShown: boolean) {
  const ref = React.useRef<HTMLDivElement>(null);
  /** The task in that column that has the focus. */
  const held = React.useRef<string | null>(null);

  // Before the paint, and after the whole change, so the task's new card is there.
  React.useLayoutEffect(() => {
    const taskId = held.current;
    if (isShown || taskId === null) return;
    held.current = null;
    if (document.activeElement !== document.body) return;
    const find = (selector: string) => ref.current?.querySelector<HTMLElement>(selector);
    (find(`[data-task="${CSS.escape(taskId)}"] a`) ?? find('a[href], button:enabled'))?.focus();
  }, [isShown]);

  return {
    ref,
    onFocus: (event: React.FocusEvent) => {
      const isThere = event.target.closest('[data-column="needs_you"]') !== null;
      held.current = isThere ? (event.target.closest<HTMLElement>('[data-task]')?.dataset.task ?? null) : null;
    },
    // Not when only the window loses the focus, and removing the card sends no event.
    onBlur: (event: React.FocusEvent) => {
      if (document.activeElement !== event.target) held.current = null;
    },
  };
}
