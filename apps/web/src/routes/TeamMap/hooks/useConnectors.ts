import * as React from 'react';
import { connector, type Box, type Gaps } from '../connectors';

export interface Line {
  key: string;
  path: string;
  /** To somebody who works for the Manager right now. */
  isWorking: boolean;
}

const boxOf = (element: Element, origin: DOMRect): Box => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left: left - origin.left, top: top - origin.top, width, height };
};

/** Reads the gaps that the stylesheet decides, so that a line and the gap it runs in agree. */
const gapsOf = (rows: Element, columns: Element): Gaps => ({
  row: Number.parseFloat(getComputedStyle(rows).rowGap) || 0,
  column: Number.parseFloat(getComputedStyle(columns).columnGap) || 0,
});

/**
 * Draws who reports to whom: from "You" to the Manager and to each role that reports to the owner,
 * and from the Manager to each of its roles. Again whenever something on the map changes its size.
 * Cards are found by `data-you`, `data-manager` and `data-role`. `data-team` holds the Manager with
 * its roles in a `data-grid`, and `data-columns` that side and the owner's roles beside it.
 * `cards` says which cards there are and on which side each stands, so that one that moves gets a
 * new line. `working` names those of the Manager that work now.
 */
export const useConnectors: (
  cards: readonly string[],
  working: readonly string[],
) => { map: React.RefObject<HTMLDivElement | null>; lines: readonly Line[] } = (cards, working) => {
  const map = React.useRef<HTMLDivElement>(null);
  const [lines, setLines] = React.useState<readonly Line[]>([]);
  const shown = cards.join(' ');
  const busy = working.join(' ');

  React.useLayoutEffect(() => {
    const root = map.current;
    const you = root?.querySelector('[data-you]');
    const columns = root?.querySelector('[data-columns]');
    const team = root?.querySelector('[data-team]');
    const manager = root?.querySelector('[data-manager]');
    if (!root || !you || !columns || !team || !manager) return;
    const grid = team.querySelector('[data-grid]');
    const roles = () => [...root.querySelectorAll<HTMLElement>('[data-role]')];

    const draw = () => {
      const origin = root.getBoundingClientRect();
      const top = (element: Element) => element.getBoundingClientRect().top - origin.top;
      const fromYou = boxOf(you, origin);
      const fromManager = boxOf(manager, origin);
      const outer = gapsOf(root, columns);
      const atWork = busy.split(' ');
      const line = (key: string, from: Box, to: Element, rowTop: number, gaps: Gaps, isWorking = false): Line => ({
        key,
        isWorking,
        path: connector(from, boxOf(to, origin), rowTop, gaps),
      });
      setLines([
        line('manager', fromYou, manager, top(columns), outer),
        ...roles().map(card => {
          const name = card.dataset.role!;
          if (!grid?.contains(card)) return line(name, fromYou, card, top(columns), outer);
          return line(name, fromManager, card, top(grid), gapsOf(team, grid), atWork.includes(name));
        }),
      ]);
    };

    draw();
    const observer = new ResizeObserver(draw);
    for (const element of [root, you, columns, manager, ...roles()]) observer.observe(element);
    return () => observer.disconnect();
  }, [shown, busy]);

  return { map, lines };
};
