import { describe, expect, it } from 'vitest';
import { labelLimits, labelStrength, placeLabels, type LabelRequest } from './labels.ts';

const VIEW = { width: 800, height: 600 };
const label = (index: number, x: number, y: number, extra: Partial<LabelRequest> = {}): LabelRequest => ({ index, x, y, gap: 12, width: 100, height: 24, ...extra });

describe('placeLabels', () => {
  it('puts a label under its node', () => {
    expect(placeLabels([label(0, 400, 300)], VIEW, [], 99)).toEqual([{ index: 0, side: 'below', x: 350, y: 312, width: 100, height: 24 }]);
  });

  it('never lets two labels touch, and keeps the first ones', () => {
    const requests = Array.from({ length: 300 }, (_, i) => label(i, (i * 97 + 300) % 800, (i * 61 + 300) % 600));
    const placed = placeLabels(requests, VIEW, [], 999);
    expect(placed[0]!.index).toBe(0);
    for (const one of placed)
      for (const two of placed)
        if (one !== two) expect(one.x < two.x + two.width && two.x < one.x + one.width && one.y < two.y + two.height && two.y < one.y + one.height).toBe(false);
  });

  it('tries the other sides before it gives up', () => {
    const at = (index: number) => label(index, 400, 300, { gap: 18 });
    const placed = placeLabels([at(0), at(1), at(2), at(3), at(4)], VIEW, [], 99);
    expect(placed.map(({ side }) => side)).toEqual(['below', 'above', 'right', 'left']);
  });

  it('keeps the side it had, so labels do not jump while the map moves', () => {
    const [placed] = placeLabels([label(0, 400, 300, { side: 'left' })], VIEW, [], 99);
    expect(placed!.side).toBe('left');
  });

  it('stays inside the view and skips nodes outside it', () => {
    const placed = placeLabels([label(0, 400, 590), label(1, -200, 300), label(2, 3, 300)], VIEW, [], 99);
    expect(placed.map(({ index, side }) => [index, side])).toEqual([[0, 'above'], [2, 'right']]);
  });

  it('does not cover other nodes, except for a label that must show', () => {
    const nodes = [-20, 0, 20].flatMap(dx => [330, 270].map(y => ({ index: 9, x: 400 + dx, y, radius: 6 }))).concat([460, 340].map(x => ({ index: 9, x, y: 300, radius: 6 })));
    expect(placeLabels([label(0, 400, 300)], VIEW, nodes, 99)).toEqual([]);
    expect(placeLabels([label(0, 400, 300, { force: true })], VIEW, nodes, 99)).toHaveLength(1);
    expect(placeLabels([label(0, 400, 300, { cover: true })], VIEW, nodes, 99)).toHaveLength(1);
    expect(placeLabels([label(9, 400, 300)], VIEW, nodes, 99)).toHaveLength(1);
  });

  it('does not let a covering label hide a node that has its own label', () => {
    const placed = placeLabels([label(0, 400, 300), label(1, 400, 276, { cover: true })], VIEW, [], 99);
    expect(placed[1]!.side).toBe('above');
  });

  it('leaves the things of the page alone, even for a label that must show', () => {
    const title = { left: 0, top: 0, width: 200, height: 60, solid: false };
    expect(placeLabels([label(0, 230, 40)], VIEW, [], 99, [title])[0]!.side).toBe('right');
    expect(placeLabels([label(0, 150, 80, { side: 'above' })], VIEW, [], 99, [title])[0]!.side).toBe('below');
    // The node itself lies under the title, so a label beside it would point at nothing.
    expect(placeLabels([label(0, 190, 50, { force: true })], VIEW, [], 99, [title])).toEqual([]);
  });

  it('stops at the limit, but shows what must show', () => {
    const requests = [0, 1, 2, 3].map(i => label(i, 100 + i * 180, 300, { force: i === 3 }));
    expect(placeLabels(requests, VIEW, [], 2).map(({ index }) => index)).toEqual([0, 1, 3]);
  });
});

describe('labelLimits', () => {
  const desktop = { width: 1848, height: 1169 };
  it('has room for most names of a normal project beside both sidebars', () => {
    expect(labelLimits({ width: 810, height: 676 }, 51).all).toBeGreaterThanOrEqual(40);
    expect(labelLimits({ width: 351, height: 557 }, 51).all).toBeGreaterThanOrEqual(10);
  });
  it('allows fewer labels on a phone and in a crowd, and never a wall of them', () => {
    expect(labelLimits({ width: 390, height: 700 }, 20).all).toBeLessThan(labelLimits(desktop, 20).all / 2);
    expect(labelLimits(desktop, 2000).all).toBeLessThan(labelLimits(desktop, 70).all / 2);
    expect(labelLimits({ width: 5000, height: 3000 }, 70).all).toBeLessThan(80);
    expect(labelLimits({ width: 0, height: 0 }, 0).all).toBeGreaterThan(0);
  });
});

describe('labelStrength', () => {
  it('is full for the leading labels and fades evenly, but never too faint to read', () => {
    const limits = { all: 40, leading: 7 };
    const strengths = Array.from({ length: 45 }, (_, rank) => labelStrength(rank, limits));
    expect(strengths.slice(0, 7).every(value => value === 1)).toBe(true);
    expect([...strengths].sort((a, b) => b - a)).toEqual(strengths);
    // About 4.5 : 1 for the darkest label colour of the theme.
    expect(strengths.at(-1)).toBeGreaterThanOrEqual(0.68);
    expect(strengths[39]).toBeLessThan(0.75);
  });
});
