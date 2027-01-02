/** Narrower than any other column, and still wide enough for its tabs and for the meters of the workstation. */
export const PANEL_DEFAULT = 320;
/** Its tabs just fit. */
export const PANEL_MIN = 280;
/** What the page beside it always keeps: about a phone. */
export const PAGE_MIN = 400;
/** Keep in sync with $sidebar-width and $sidebar-width-small in styles/variables.scss. */
const SIDEBAR = { full: 248, small: 60 } as const;
/** Keep in sync with $panel-gap, and the lines around the page. */
const EDGES = 8 + 2;

/** The widest the panel can be in a window of this width. */
export const widestPanel = (windowWidth: number, isSidebarSmall: boolean): number =>
  Math.max(PANEL_MIN, Math.floor(windowWidth) - SIDEBAR[isSidebarSmall ? 'small' : 'full'] - EDGES - PAGE_MIN);

/** The width to show for the one that was chosen. Null: none was. */
export const shownWidth = (chosen: number | null, widest: number): number => Math.round(Math.min(widest, Math.max(PANEL_MIN, chosen ?? PANEL_DEFAULT)));

/** Of what the browser has stored, which anybody could have written. */
export const readWidth = (stored: string | null): number | null => {
  const width = Number(stored);
  return stored !== null && Number.isFinite(width) && width > 0 ? width : null;
};
