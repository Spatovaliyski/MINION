import type { TokenUse } from '@orc/contracts';
import { formatTokens } from './quantity';
import type { Line } from './taskLine';

/** What the agents of a task have used. Null while no provider has said it: a guess would pass for a measurement. */
export const tokenLine = (usage: TokenUse | null): Line | null => {
  if (!usage) return null;
  const { inputTokens, cachedTokens, cacheWriteTokens, outputTokens } = usage;
  const total = inputTokens + cachedTokens + cacheWriteTokens + outputTokens;
  if (total === 0) return null;
  const values = { total: formatTokens(total), reused: formatTokens(cachedTokens) };
  return { key: cachedTokens > 0 ? 'taskPanel.usage.reused' : 'taskPanel.usage.total', values };
};
