/** A card's place inside the map, in pixels. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The room between cards: between the rows, and between the columns. */
export interface Gaps {
  row: number;
  column: number;
}

const middle = (box: Box) => box.left + box.width / 2;
const bottom = (box: Box) => box.top + box.height;

const path = (...points: readonly (readonly [number, number])[]): string => points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'} ${x} ${y}`).join(' ');

/**
 * The line from a card down to another one. It runs only through the gaps between the cards:
 * straight down to a card in the first row, beside the cards of that row to one below. There it
 * passes on the card's side that faces where it comes from.
 */
export const connector = (from: Box, to: Box, firstRowTop: number, gaps: Gaps): string => {
  const startX = middle(from);
  const endX = middle(to);
  const busY = firstRowTop - gaps.row / 2;

  if (to.top <= firstRowTop + 1) {
    // A corner with nothing between its two sides would show as a kink.
    return Math.abs(startX - endX) < 1 ? path([endX, bottom(from)], [endX, to.top]) : path([startX, bottom(from)], [startX, busY], [endX, busY], [endX, to.top]);
  }
  // By the far side, the line to a card at the left would leave the map. A card right below is passed
  // at its left, also where its middle is off by a fraction of a pixel.
  const besideX = endX < startX - 1 ? to.left + to.width + gaps.column / 2 : to.left - gaps.column / 2;
  const aboveY = to.top - gaps.row / 2;
  return path([startX, bottom(from)], [startX, busY], [besideX, busY], [besideX, aboveY], [endX, aboveY], [endX, to.top]);
};
