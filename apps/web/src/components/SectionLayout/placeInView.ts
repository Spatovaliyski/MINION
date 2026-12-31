/** A title this close below the top of the view counts as reached. More than the room a jump leaves above one. */
const READ_LINE_PX = 80;

/**
 * Which place is being read: the last one whose title has reached the top, and the first before any
 * has. At the end of the page the last titles can't get that high, so there the chosen one stays if
 * it shows, and otherwise the last one wins. `tops` and `view` are in the same coordinates.
 */
export function placeInView({ tops, view, isAtEnd, chosen }: placeInView.Args): number {
  if (isAtEnd) {
    const top = tops[chosen];
    return top !== undefined && top >= view.top && top < view.bottom ? chosen : tops.length - 1;
  }
  let reached = 0;
  tops.forEach((top, index) => {
    if (top <= view.top + READ_LINE_PX) reached = index;
  });
  return reached;
}

export namespace placeInView {
  export interface Args {
    tops: readonly number[];
    view: { top: number; bottom: number };
    isAtEnd: boolean;
    /** The place the address names, or -1. */
    chosen: number;
  }
}
