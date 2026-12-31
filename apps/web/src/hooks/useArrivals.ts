import * as React from 'react';

/** How long a row counts as new. Longer than its way in, so another render in between doesn't cut that short. */
const FRESH_MS = 1000;

/**
 * For a list that grows at its end and whose rows are built again while it scrolls: tells which
 * rows have just arrived, so only those get an entrance. Rows that were there at the start, or
 * were added in front, never count, and neither does a list that was swapped for another one.
 */
export function useArrivals(keys: readonly string[]): (key: string) => boolean {
  /** When each row arrived. 0 for one that was never new. */
  const [arrivals] = React.useState(() => new Map(keys.map(key => [key, 0])));

  // Written while rendering, because the row needs to know the first time it is drawn. Doing it
  // twice changes nothing.
  const lastKnown = keys.findLastIndex(key => arrivals.has(key));
  const isOtherList = lastKnown === -1 && arrivals.size > 0;
  keys.forEach((key, index) => {
    if (!arrivals.has(key)) arrivals.set(key, index > lastKnown && !isOtherList ? Date.now() : 0);
  });

  return key => Date.now() - (arrivals.get(key) ?? 0) < FRESH_MS;
}
