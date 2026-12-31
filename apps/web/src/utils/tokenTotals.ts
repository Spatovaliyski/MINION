import type { GroupUsage } from '@orc/contracts';

export interface TokenSum {
  /** Read by the model for the first time, what was written to the cache included. */
  newInput: number;
  /** Read from the cache. Never added to `newInput`: it costs far less, so one number would mislead. */
  reused: number;
  output: number;
  turns: number;
  /** Turns that are in none of the three numbers, because their provider did not say. */
  unreported: number;
}

export const tokenSum = (groups: readonly GroupUsage[]): TokenSum =>
  groups.reduce<TokenSum>(
    (sum, { turns, unreported, usage }) => ({
      // Not every provider tells apart what was written to the cache, so only the two together compare.
      newInput: sum.newInput + usage.inputTokens + usage.cacheWriteTokens,
      reused: sum.reused + usage.cachedTokens,
      output: sum.output + usage.outputTokens,
      turns: sum.turns + turns,
      unreported: sum.unreported + unreported,
    }),
    { newInput: 0, reused: 0, output: 0, turns: 0, unreported: 0 },
  );
