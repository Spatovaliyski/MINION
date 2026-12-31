import * as React from 'react';
import { urgencyOf, type DockItem } from 'utils/dockItems';

const NONE: ReadonlySet<string> = new Set();

const readAway = (storageKey: string): ReadonlySet<string> => {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter(key => typeof key === 'string') : []);
  } catch {
    return NONE;
  }
};

/**
 * Which of the things that wait for the owner is in view above the message box, and whether the owner
 * has put them away. That is only a matter of this tab: they still wait. A new one brings the dock back.
 * `chat` names the conversation, each of which has its own dock.
 */
export function useOwnerDock(items: readonly DockItem[], chat: string) {
  const storageKey = `minion.dock-put-away/${chat}`;
  const [shown, setShown] = React.useState<{ key: string | null; index: number }>({ key: null, index: 0 });
  const [away, setAway] = React.useState(() => readAway(storageKey));
  /** Counts how often one was asked for from elsewhere on the page. */
  const [asked, setAsked] = React.useState(0);

  const fresh = items.find(({ key }) => !away.has(key));
  const isAway = items.length > 0 && fresh === undefined;
  // What arrives while the others are put away is the one to show. Adjusted during render, so that no other flashes up.
  const isNew = fresh !== undefined && items.some(({ key }) => away.has(key));
  const found = items.findIndex(({ key }) => key === (isNew ? fresh.key : shown.key));
  // The next one takes the place of one that was decided, unless something more urgent came in meanwhile.
  const next = Math.max(0, Math.min(shown.index, items.length - 1));
  const index = found >= 0 ? found : items[next] && urgencyOf(items[0]!) < urgencyOf(items[next]) ? 0 : next;
  const current = items[index] ?? null;
  if (isNew) setAway(NONE);
  // One that is over is forgotten: the same task can stop a second time.
  else if ([...away].some(key => !items.some(item => item.key === key))) setAway(new Set([...away].filter(key => items.some(item => item.key === key))));
  // By its key, so that neither a new one nor a decision from another device puts another one under the finger.
  if (current && (current.key !== shown.key || index !== shown.index)) setShown({ key: current.key, index });

  React.useEffect(() => {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify([...away]));
    } catch {
      // Private-mode browsers reject writes; the choice still holds while the page is open.
    }
  }, [away, storageKey]);

  const show = (key: string) => {
    setAway(NONE);
    setShown({ key, index: items.findIndex(item => item.key === key) });
  };

  return {
    current,
    index,
    /** The kind of what waits here in full view. Null when nothing waits or it is put away. */
    inView: current !== null && !isAway ? current.kind : null,
    isAway,
    putAway: () => setAway(new Set(items.map(({ key }) => key))),
    /** Also brings them back. */
    show,
    /** From its line in the conversation: the card also takes the focus, which shows where it is. */
    pointTo: (key: string) => {
      show(key);
      setAsked(count => count + 1);
    },
    asked,
    /** Round and round. */
    step: (by: 1 | -1) => show(items[(index + by + items.length) % items.length]!.key),
  };
}
