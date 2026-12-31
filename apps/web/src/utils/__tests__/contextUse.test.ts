import type { ContextPart } from '@orc/contracts';
import { groupParts, isNearlyFull, shareOf, slicesOf } from 'utils/contextUse';

const part = (kind: ContextPart['kind'], size: number): ContextPart => ({ id: null, kind, name: `${kind} ${size}`, size });

describe('contextUse', () => {
  it('should give the share only when both numbers are known, and never past full', () => {
    expect([shareOf({ used: 84_999, window: 200_000 }), shareOf({ used: 9, window: 3 })]).toEqual([42, 100]);
    expect([shareOf({ used: 9, window: null }), shareOf({ used: null, window: 9 })]).toEqual([null, null]);
  });

  it('should warn before the conversation is summarized, not only before the window is full', () => {
    expect(isNearlyFull({ used: 170, window: 200 })).toBe(false);
    expect(isNearlyFull({ used: 180, window: 200 })).toBe(true);
    expect(isNearlyFull({ used: 151, window: 200, compactAt: 167 })).toBe(true);
    expect(isNearlyFull({ used: null, window: 200 })).toBe(false);
  });

  it('should count only what takes room, and keep the rest apart', () => {
    const [small, large, buffer, free, deferred] = [part('used', 10), part('used', 30), part('buffer', 20), part('free', 40), part('deferred', 500)];
    expect(groupParts([small!, buffer!, deferred!, large!, free!])).toEqual({ used: [large, small], room: [free, buffer], deferred: [deferred], sum: 40 });
  });

  it('should lay the parts side by side and stay inside the bar', () => {
    const places = (window: number) => slicesOf([part('used', 50), part('free', 150)], window).map(({ start, width }) => [start, width]);
    expect(places(200)).toEqual([[0, 25], [25, 75]]);
    expect(places(400)).toEqual([[0, 12.5], [12.5, 37.5]]);
    expect(places(100)).toEqual([[0, 25], [25, 75]]);
  });
});
