import { toCss, type Rgb } from './color.ts';
import type { OverlayBox } from './types.ts';

/** How far the map takes to come back beside an overlay. */
const SOFTNESS = 30;
/** Not quite all of the map: a hard black hole would be louder than the threads. */
const STRENGTH = 0.86;

export interface Shade {
  element: HTMLElement;
  set(overlays: readonly OverlayBox[], ground: Rgb): void;
}

/**
 * A soft patch of the ground colour behind each overlay that isn't solid. Plain elements and not a part of the drawing: the browser
 * paints them once, so they cost nothing per frame.
 */
export const createShade = (): Shade => {
  const element = document.createElement('div');
  Object.assign(element.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  return {
    element,
    set: (overlays, ground) => {
      const color = toCss(ground, STRENGTH);
      element.replaceChildren(
        ...overlays.filter(({ solid }) => !solid).map(({ left, top, width, height }) => {
          const patch = document.createElement('div');
          // The blur starts inside of the shadow. Grown by as much, it is full where the overlay ends.
          Object.assign(patch.style, {
            position: 'absolute',
            left: `${left}px`,
            top: `${top}px`,
            width: `${width}px`,
            height: `${height}px`,
            borderRadius: `${SOFTNESS / 2}px`,
            backgroundColor: color,
            boxShadow: `0 0 ${SOFTNESS}px ${SOFTNESS}px ${color}`,
          });
          return patch;
        }),
      );
    },
  };
};
