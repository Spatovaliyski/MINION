import type { TFunction } from 'i18next';
import { DIRECT_ROLE, effortFor, modelFor, type AccountView, type ModelInfo, type RoleBinding, type SessionView, type TaskView, type TurnSetup } from '@orc/contracts';
import { effortName } from './effort';
import type { ProjectData } from './liveViews';
import { modelName } from './models';

/** The name of what a turn really runs with. Null for the usual one when the provider doesn't say which that is. */
const nameOf = ({ model, reported }: TurnSetup, models: readonly ModelInfo[]): string | null => {
  if (reported) return reported.modelName ?? modelName(reported.model, models);
  return model === null ? (models.find(({ isDefault }) => isDefault)?.name ?? null) : modelName(model, models);
};

/** Model and effort in a few words, such as "Opus 5.6, High". An effort left to the provider is only called usual, because which one that is would be a guess. */
export const setupText = (setup: TurnSetup, models: readonly ModelInfo[], t: TFunction): string => {
  const { reported } = setup;
  const model = nameOf(setup, models) ?? t('composer.facts.usual_model');
  const effort = reported?.effort ?? setup.effort;
  const entry = models.find(({ id }) => id === reported?.model) ?? models.find(({ id, isDefault }) => (setup.model === null ? isDefault : id === setup.model));
  // There is nothing to say about the effort of a model that has none.
  if (effort === null && entry?.efforts?.length === 0) return model;
  return t('composer.facts.setup_short', { model, effort: effort === null ? t('composer.facts.usual_effort') : effortName(effort, entry?.id ?? null, models) });
};

/** Whether the choices above the message box say the same already. */
const isSaid = (setup: TurnSetup, { model, effort }: RoleBinding, models: readonly ModelInfo[]): boolean => {
  const named = models.find(({ id, isDefault }) => (model === null ? isDefault : id === model))?.name;
  return setup.model === model && setup.effort === (effort ?? null) && (!setup.reported || nameOf(setup, models) === named);
};

/**
 * What the running turn of a conversation was started with, or else its last one. Before the first, what that would
 * start with, once its account is known. Null when nobody can tell, and when the chat shows it elsewhere.
 */
export const setupOf = (
  { roles, direct }: Pick<ProjectData, 'roles' | 'direct'>,
  { role: roleName, session, task, hasEnded }: { role: string; session: SessionView | undefined; task: TaskView | undefined; hasEnded: boolean },
  accounts: readonly AccountView[],
): { setup: TurnSetup; models: readonly ModelInfo[] } | null => {
  const bindings = (roleName === DIRECT_ROLE ? direct : roles.find(({ name }) => name === roleName))?.bindings ?? [];
  const [only] = bindings.length === 1 ? bindings : [];
  const accountId = session?.accountId ?? only?.accountId;
  const models = accounts.find(({ id }) => id === accountId)?.models ?? [];
  const binding = bindings.find(row => row.accountId === accountId);

  const next = (): TurnSetup | null => {
    if (hasEnded || !binding) return null;
    const model = modelFor(binding.model, task?.model ?? null, models);
    return { model, effort: effortFor(binding.effort, task?.effort ?? null, model, models) ?? null };
  };
  const setup = session && session.setup !== null ? (session.setup ?? null) : next();
  if (setup === null) return null;
  // Only the agent without a team has its choices there all the time, those of its first account.
  const isFirst = binding !== undefined && bindings.every(({ rank }) => rank >= binding.rank);
  return roleName === DIRECT_ROLE && !hasEnded && isFirst && isSaid(setup, binding, models) ? null : { setup, models };
};
