export interface Box {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Between the button and what it opens. Keep in sync with the dropdown lists of components/ui/Select. */
const GAP = 4;

/** `low` last, so what is larger than its room starts at the start and not outside of it. */
const clamp = (value: number, low: number, high: number) => Math.max(Math.min(value, high), low);

/**
 * Where a list goes that opens from a button, in pixels of the window. It opens below, above where
 * only that side has room, and moves over the button where neither has. `room` is what of the window
 * it may cover.
 */
export const popupPlace = (button: Box, size: { width: number; height: number }, room: Box, align: 'start' | 'end') => {
  const below = button.bottom + GAP;
  const above = button.top - GAP - size.height;
  const isAbove = below + size.height > room.bottom && above >= room.top;
  return {
    top: clamp(isAbove ? above : below, room.top, room.bottom - size.height),
    left: clamp(align === 'start' ? button.left : button.right - size.width, room.left, room.right - size.width),
    isAbove,
  };
};

/**
 * Where a second list goes that opens from a row of the first, with its top at `top`: at its right, at its left where only
 * that side has room, and over the first where neither has, as on a phone.
 */
export const besidePlace = (top: number, list: Box, size: { width: number; height: number }, room: Box) => {
  const right = list.right + GAP;
  const left = list.left - GAP - size.width;
  const isLeft = right + size.width > room.right && left >= room.left;
  return {
    top: clamp(top, room.top, room.bottom - size.height),
    left: clamp(isLeft ? left : right, room.left, room.right - size.width),
  };
};

/** Whether nothing of the button is left to see in what was scrolled. */
export const isScrolledAway = (button: Box, scroller: Box) =>
  button.bottom <= scroller.top || button.top >= scroller.bottom || button.right <= scroller.left || button.left >= scroller.right;
