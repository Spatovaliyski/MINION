import type { TFunction } from 'i18next';
import { AUTO_EFFORT, AUTO_MODEL, effortFor, mergeEfforts, modelFor, modelsBehind, readableEffort, type AccountView, type EffortLevel, type ModelChoice, type ModelInfo, type RoleBinding } from '@orc/contracts';

/**
 * The levels to offer for an account's model choice, as its provider names and orders them. With Auto, or with a usual
 * model the provider doesn't name, any of its models may run, so all their levels are offered: a turn whose model
 * doesn't take the chosen one gets the usual effort.
 */
export const effortLevels = (choice: ModelChoice, models: readonly ModelInfo[]): EffortLevel[] =>
  mergeEfforts(modelsBehind(choice, models).map(({ efforts }) => efforts ?? []));

/** The provider's name of a level, from the chosen model if that has it. A level that no model has any more is shown by its id. */
export const effortName = (id: string, choice: ModelChoice, models: readonly ModelInfo[]): string =>
  [...modelsBehind(choice, models), ...models].flatMap(({ efforts }) => efforts ?? []).find(level => level.id === id)?.name ?? readableEffort(id);

/** A level in a list of choices, with what its provider says about it. */
export const effortLabel = ({ name, description, mark }: EffortLevel, t: TFunction): string => {
  const level = mark ? t(`team.effort.${mark}`, { level: name }) : name;
  return description ? t('team.effort.described', { level, description }) : level;
};

/** The effort after another model was chosen. A level that the new model doesn't have goes with the old one. */
export const keptEffort = (effort: string | undefined, choice: ModelChoice, models: readonly ModelInfo[]): string | undefined => {
  const levels = effortLevels(choice, models);
  return (effort === AUTO_EFFORT && levels.length > 0) || levels.some(({ id }) => id === effort) ? effort : undefined;
};

/**
 * The levels a task of a role can name: those that count with this model on the accounts whose effort is Auto. As with
 * `autoModels`, not those of an account that nothing starts on. `model` null: none was chosen for the task.
 */
export const autoEfforts = (bindings: readonly RoleBinding[], accounts: readonly AccountView[], model: string | null): EffortLevel[] => {
  const usable = [...bindings]
    .sort((a, b) => a.rank - b.rank)
    .flatMap(binding => {
      const account = accounts.find(({ id, enabled, status }) => id === binding.accountId && enabled && status === 'ready');
      return account ? [{ binding, models: account.models, used: modelFor(binding.model, model, account.models) }] : [];
    });
  // The task goes to an account that has its model, so the others say nothing about its levels.
  const having = usable.filter(({ binding, used }) => binding.model === AUTO_MODEL && model !== null && used === model);
  return mergeEfforts(
    (having.length > 0 ? having : usable)
      .filter(({ binding }) => binding.effort === AUTO_EFFORT)
      .map(({ used, models }) => effortLevels(used, models).filter(({ id }) => effortFor(AUTO_EFFORT, id, used, models) !== undefined)),
  );
};
