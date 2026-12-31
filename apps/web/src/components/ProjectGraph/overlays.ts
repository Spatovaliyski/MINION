import type { OverlayBox } from '@orc/graph-view';

const MARK = 'data-over-map';

/** Spread onto everything that lies over the map. The map keeps its labels away from there and fades out behind it. */
export const OVER_MAP = { [MARK]: 'open' } as const;
/** For a panel that hides the map by itself, so nothing has to fade. */
export const COVERS_MAP = { [MARK]: 'solid' } as const;

/** The marked elements beside the map, measured from its corner. Parts outside of the map are cut off. */
export const overlaysOf = (host: HTMLElement): { elements: Element[]; boxes: OverlayBox[] } => {
  const elements = [...host.parentElement!.querySelectorAll(`[${MARK}]`)];
  const map = host.getBoundingClientRect();
  const boxes = elements.flatMap(element => {
    const box = element.getBoundingClientRect();
    const [left, top] = [Math.max(box.left, map.left), Math.max(box.top, map.top)];
    const [width, height] = [Math.min(box.right, map.right) - left, Math.min(box.bottom, map.bottom) - top];
    return width > 0 && height > 0 ? [{ left: left - map.left, top: top - map.top, width, height, solid: element.getAttribute(MARK) === 'solid' }] : [];
  });
  return { elements, boxes };
};
