import * as React from 'react';

/** What the side panel can show beside the page, besides a task. */
export type PlaceId = 'agents' | 'files' | 'browser' | 'terminal' | 'workstation';

export interface Place {
  id: PlaceId;
  label: string;
  /** About 14px. */
  icon: React.ReactNode;
  /** Mounted only while it is shown. */
  content: React.ReactNode;
  /** It takes all the room, up to the edges, and scrolls by itself. */
  isFull?: boolean;
}

/** The side panel of the layout around the reader. */
export interface SidePanelState {
  places: readonly Place[];
  /** What is on screen. Null while the panel is closed. */
  shown: PlaceId | 'task' | null;
  /** There is a task to go back to. */
  hasTask: boolean;
  /** A column beside the page. Otherwise it lies over the page. */
  isColumn: boolean;
  /** The column takes most of the page's width, such as to read changes. */
  isBig: boolean;
  setBig: (isBig: boolean) => void;
  open: (what: PlaceId | 'task') => void;
}

export const SidePanelContext = React.createContext<SidePanelState | null>(null);

/** Null outside the layout, where there is no panel. */
export const useSidePanel = (): SidePanelState | null => React.useContext(SidePanelContext);
