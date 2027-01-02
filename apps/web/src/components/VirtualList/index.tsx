import { useVirtualizer } from '@tanstack/react-virtual';
import * as React from 'react';
import cssClasses from './VirtualList.scss';

// About one screen of short rows, so a fast flick rarely shows blank space.
const OVERSCAN = 8;
/** Close enough to the end to mean "I'm following along". */
const END_THRESHOLD = 48;
/** Rows left above the view when the next page is asked for. */
const NEAR_START_ROWS = 10;
const ROW_GAP = 18;
const START_PADDING = 20;
/** As high as the fade over the end, so that the last row stands clear of it. Keep in sync with `$list-fade`. */
const END_PADDING = 32;
const ESTIMATED_ROW_HEIGHT = 72;

/**
 * A scrolling list that only draws the rows in view and reads from the bottom, like a chat:
 * it opens at the end, stays there while rows arrive or grow, and keeps the row you are
 * reading in place while others are added in front.
 *
 * The virtualizer writes positions straight to the elements. That makes this the one
 * component whose elements have inline styles.
 */
export function VirtualList<T>({ rows, rowKey, renderRow, label, handle, isHeld = false, onAtEndChange, onNearStart }: VirtualList.Props<T>) {
  const scroller = React.useRef<HTMLDivElement>(null);
  const isFollowing = React.useRef(true);
  const reported = React.useRef(true);
  const setFollowing = (atEnd: boolean) => {
    isFollowing.current = atEnd;
    if (reported.current !== atEnd) onAtEndChange?.((reported.current = atEnd));
  };
  // For the listeners below, which stay for as long as the list does.
  const latestSetFollowing = React.useRef(setFollowing);
  const latestIsHeld = React.useRef(isHeld);
  React.useLayoutEffect(() => {
    latestSetFollowing.current = setFollowing;
    latestIsHeld.current = isHeld;
  });
  // The virtualizer compares keys of the old and the new list, so each list needs its own reader.
  const getItemKey = React.useCallback((index: number) => rowKey(rows[index]!), [rows, rowKey]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    getItemKey,
    overscan: OVERSCAN,
    gap: ROW_GAP,
    paddingStart: START_PADDING,
    paddingEnd: END_PADDING,
    anchorTo: isHeld ? 'start' : 'end',
    followOnAppend: !isHeld,
    scrollEndThreshold: END_THRESHOLD,
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
    // Being short of the end says nothing here: a new row is there a moment before the list has
    // followed it. Only scrolling away counts, see below.
    onChange: instance => {
      if (instance.isAtEnd()) setFollowing(true);
    },
  });

  React.useImperativeHandle(handle, () => ({ scrollToEnd: () => virtualizer.scrollToEnd() }), [virtualizer]);

  // The list mounts with its rows, so there is nothing to append and follow yet. Until it has
  // arrived at the end it is at the start, which must not count as having scrolled there.
  const [isPlaced, setIsPlaced] = React.useState(false);
  React.useLayoutEffect(() => {
    virtualizer.scrollToEnd({ onSettled: () => setIsPlaced(true) });
  }, [virtualizer]);

  // The virtualizer follows rows, not the view. A keyboard that opens, a line that appears
  // below the list or a hidden tab, which gets no animation frames, would leave the end behind.
  React.useEffect(() => {
    const element = scroller.current!;
    let height = element.clientHeight;

    const onScroll = () => {
      // Only the user leaves the end. With another height this is a resize that the observer
      // hears about in a moment.
      if (document.visibilityState === 'hidden' || element.clientHeight !== height) return;
      latestSetFollowing.current(element.scrollHeight - height - element.scrollTop <= END_THRESHOLD);
    };
    const keepEnd = () => {
      height = element.clientHeight;
      if (isFollowing.current && !latestIsHeld.current && document.visibilityState !== 'hidden') virtualizer.scrollToEnd();
    };

    const observer = new ResizeObserver(keepEnd);
    observer.observe(element);
    element.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('visibilitychange', keepEnd);
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', keepEnd);
    };
  }, [virtualizer]);

  // What arrives while it is held moves the end away without any scrolling.
  React.useEffect(() => {
    const element = scroller.current!;
    if (isHeld) latestSetFollowing.current(element.scrollHeight - element.clientHeight - element.scrollTop <= END_THRESHOLD);
  }, [isHeld, rows]);

  const items = virtualizer.getVirtualItems();
  const isNearStart = isPlaced && (items[0]?.index ?? 0) < NEAR_START_ROWS;
  React.useEffect(() => {
    if (isNearStart) onNearStart?.();
  }, [isNearStart, onNearStart, rows.length]);

  return (
    // Focusable, so the arrow and page keys scroll it.
    <div ref={scroller} className={cssClasses.scroller} role="region" aria-label={label} tabIndex={0}>
      <div ref={virtualizer.containerRef} className={cssClasses.sizer}>
        {items.map(item => (
          <div key={item.key} ref={virtualizer.measureElement} data-index={item.index} className={cssClasses.row}>
            {renderRow(rows[item.index]!)}
          </div>
        ))}
      </div>
    </div>
  );
}

export namespace VirtualList {
  export interface Handle {
    scrollToEnd: () => void;
  }
  export interface Props<T> {
    /** Oldest first. */
    rows: readonly T[];
    /** Stable for as long as the row exists, and the same function on every render. */
    rowKey: (row: T) => string;
    renderRow: (row: T) => React.ReactNode;
    /** Names the region for screen readers. */
    label: string;
    handle?: React.Ref<Handle>;
    /** Stays where it is, whatever arrives: somebody types in a row, which must not move away. */
    isHeld?: boolean;
    /** The user has left the end, or is there again. */
    onAtEndChange?: (atEnd: boolean) => void;
    /** The top is near: load what comes before. Leave it out when there is nothing. */
    onNearStart?: () => void;
  }
}
