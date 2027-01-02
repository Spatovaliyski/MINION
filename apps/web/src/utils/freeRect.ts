/** How far inside its edges an element is looked at. */
const INSET = 2;
const SHARES = [0, 0.5, 1];

/** Where an element is on the screen. Null while something else, such as a menu, lies over a part of it, or when it has no size. */
export const freeRect = (element: Element): { x: number; y: number; width: number; height: number } | null => {
  const { x, y, width, height } = element.getBoundingClientRect();
  if (width <= 2 * INSET || height <= 2 * INSET) return null;
  const isFree = SHARES.every(across =>
    SHARES.every(down => {
      const top = document.elementFromPoint(x + INSET + across * (width - 2 * INSET), y + INSET + down * (height - 2 * INSET));
      return top !== null && element.contains(top);
    }),
  );
  return isFree ? { x, y, width, height } : null;
};
