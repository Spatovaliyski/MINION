import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { stackOn, stackPart, wholeStack, type Stacked } from '../stack.ts';

const placed = (stackBaseSha: string, stackSha: string, stackTopSha: string): Stacked => ({ stackBaseSha, stackSha, stackTopSha });
const [one, two, three] = [placed('main', 's1', 's3'), placed('s1', 's2', 's3'), placed('s2', 's3', 's3')] as [Stacked, Stacked, Stacked];
const none: Stacked = { stackSha: null, stackBaseSha: null, stackTopSha: null };

describe('stackOn', () => {
  it('should find it from the bottom, whatever the order', () => {
    expect(stackOn([three, none, one, two], 'main')).toEqual([one, two, three]);
    // The first one has landed.
    expect(stackOn([three, two], 's1')).toEqual([two, three]);
    expect(wholeStack([three, two])).toEqual([two, three]);
  });

  it('should be nothing without one of its tasks, or when the base branch has moved', () => {
    expect(stackOn([one, three], 'main')).toBeNull();
    expect(stackOn([one, two], 'main')).toBeNull();
    expect(stackOn([one, two, three], 'other')).toBeNull();
    expect(stackOn([none], 'main')).toBeNull();
    expect(wholeStack([one, three])).toBeNull();
  });

  it('should not mix it with an older one on the same commit', () => {
    expect(stackOn([placed('main', 'x1', 'x2'), one, two, three], 'main')).toEqual([one, two, three]);
  });
});

it('always comes to an end, lands all that is good and blames only what fails on the base branch', () => {
  fc.assert(
    // Bad: fails alone. The other numbers: fails together with the task before it.
    fc.property(fc.array(fc.constantFrom('good', 'bad', 'pair'), { minLength: 1, maxLength: 9 }), kinds => {
      const base: number[] = [];
      let open = kinds.map((_, i) => i);
      const passes = (tasks: readonly number[]) => !tasks.some(i => kinds[i] === 'bad' || (kinds[i] === 'pair' && tasks.includes(i - 1)));
      let checks = 0;
      let results = new Map<string, 'passed' | 'failed'>();
      while (open.length > 0) {
        const stack = open.map((task, i) => ({ task, ...placed(String(i), String(open[i]), '') }));
        const count = stackPart(stack, sha => results.get(sha) ?? null);
        const part = open.slice(0, count);
        const top = String(part.at(-1));
        if (!results.has(top)) checks++;
        expect(checks).toBeLessThan(100);
        const isGood = passes([...base, ...part]);
        results.set(top, isGood ? 'passed' : 'failed');
        if (isGood) base.push(...part);
        else if (count > 1) continue;
        else {
          expect(passes([...base, ...part])).toBe(false);
          // What stood on top of it is made anew.
          results = new Map();
        }
        open = open.slice(part.length);
      }
      expect(passes(base)).toBe(true);
      expect(kinds.every((kind, i) => kind !== 'good' || base.includes(i))).toBe(true);
      const bad = kinds.length - base.length;
      if (bad === 0) expect(checks).toBe(1);
      expect(checks).toBeLessThanOrEqual(1 + bad * (Math.ceil(Math.log2(kinds.length + 1)) + 2) * 2);
    }),
  );
});
