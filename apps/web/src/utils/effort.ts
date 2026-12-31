import { AUTO_MODEL, type ModelChoice, type ModelInfo } from '@orc/contracts';

/** Lowest first. A provider may add levels, and those come last. */
const ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const LEVEL_KEYS: Partial<Record<string, string>> = {
  none: 'team.effort.none',
  minimal: 'team.effort.minimal',
  low: 'team.effort.low',
  medium: 'team.effort.medium',
  high: 'team.effort.high',
  xhigh: 'team.effort.xhigh',
  max: 'team.effort.max',
};

/** The translated name of a level, or the provider's own word for one the app doesn't know yet. */
export const effortName = (level: string, t: (key: string) => string): string => {
  const key = LEVEL_KEYS[level];
  return key ? t(key) : level;
};

const rank = (level: string): number => (ORDER.includes(level) ? ORDER.indexOf(level) : ORDER.length);

/**
 * The levels to offer for an account's model choice. With Auto, or with a usual model the provider
 * doesn't name, any of its models may run, so all their levels are offered: a turn whose model
 * doesn't take the chosen one gets the usual effort.
 */
export const effortLevels = (choice: ModelChoice, models: readonly ModelInfo[]): string[] => {
  const known = choice === AUTO_MODEL ? undefined : models.find(model => (choice === null ? model.isDefault : model.id === choice));
  const from = known ? [known] : choice === null || choice === AUTO_MODEL ? models : [];
  return [...new Set(from.flatMap(model => model.efforts ?? []))].sort((a, b) => rank(a) - rank(b));
};

/** The level after another model was chosen. One that the new model doesn't have goes with the old one. */
export const keptEffort = (effort: string | undefined, choice: ModelChoice, models: readonly ModelInfo[]): string | undefined =>
  effort !== undefined && effortLevels(choice, models).includes(effort) ? effort : undefined;
