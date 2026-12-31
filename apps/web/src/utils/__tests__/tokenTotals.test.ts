import { groupUsage } from '../../testing/fixtures';
import { tokenSum } from '../tokenTotals';

describe('tokenSum', () => {
  it('should keep reused input apart and count what was written to the cache as new', () => {
    const lead = groupUsage({ turns: 3, unreported: 1, usage: { inputTokens: 100, cachedTokens: 5000, cacheWriteTokens: 20, outputTokens: 7 } });
    const worker = groupUsage({ group: 'worker', usage: { inputTokens: 1, cachedTokens: 2, cacheWriteTokens: 3, outputTokens: 4 } });

    expect(tokenSum([lead, worker])).toEqual({ newInput: 124, reused: 5002, output: 11, turns: 4, unreported: 1 });
  });

  it('should be zero turns without any group', () => {
    expect(tokenSum([])).toEqual({ newInput: 0, reused: 0, output: 0, turns: 0, unreported: 0 });
  });
});
