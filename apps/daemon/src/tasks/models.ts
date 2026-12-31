import { AUTO_EFFORT, AUTO_MODEL, effortFor, effortOfTask, mergeEfforts, modelOfTask, modelsBehind, OrcError, type EffortLevel, type Id, type ModelInfo, type Reader, type Role, type TaskView } from '@orc/contracts';
import { need } from '../emit.ts';

const resolve = (read: Reader, bindings: Role['bindings'], accountId: Id | null, model: string | null): string | null =>
  modelOfTask({ accountId, model }, bindings, id => read.account(id)?.models ?? []);

/** What a turn on this account runs with. */
export const modelOfTurn = (read: Reader, role: Role, accountId: Id, taskModel: string | null): string | null =>
  resolve(read, role.bindings, accountId, taskModel);

/** The effort of a turn on this account, with the model that `modelOfTurn` gives. */
export const effortOfTurn = (read: Reader, role: Role, accountId: Id, model: string | null, taskEffort: string | null): string | undefined =>
  effortFor(role.bindings.find(binding => binding.accountId === accountId)?.effort, taskEffort, model, read.account(accountId)?.models ?? []);

interface ModelFacts {
  model: string | null;
  chosenModelNotUsed: string | null;
  effort: string | null;
  chosenEffortNotUsed: string | null;
}

/** For a task that somebody chose a model or an effort for: what its next turn really gets, and the choice where that is another. */
export const modelFacts = (read: Reader, { projectId, role, accountId, model, effort }: TaskView): ModelFacts => {
  const bindings = read.role(projectId, role)?.bindings ?? [];
  const usedModel = model === null ? null : resolve(read, bindings, accountId, model);
  const usedEffort = effort === null ? null : effortOfTask({ accountId, model, effort }, bindings, id => read.account(id)?.models ?? []);
  return { model: usedModel, chosenModelNotUsed: usedModel === model ? null : model, effort: usedEffort, chosenEffortNotUsed: usedEffort === effort ? null : effort };
};

/** The open conversation of this task stays on its account, so a model or effort of another one doesn't count for now. Null when what was changed does. */
export const whyNotUsed = (read: Reader, taskId: Id, changed: { model: boolean; effort: boolean }): string | null => {
  const task = need(read.taskView(taskId), 'task');
  const { chosenModelNotUsed, chosenEffortNotUsed } = modelFacts(read, task);
  if (task.accountId === null) return null;
  const alias = read.account(task.accountId)?.alias ?? 'its account';
  const notes = [
    ...(changed.model && chosenModelNotUsed !== null
      ? [`This task has begun on "${alias}", which doesn't use "${chosenModelNotUsed}" for it. The model counts only if the task moves to an account that has it.`]
      : []),
    ...(changed.effort && chosenEffortNotUsed !== null ? [`"${alias}" doesn't use the effort "${chosenEffortNotUsed}" with the model of this task, so it runs with the usual one.`] : []),
  ];
  return notes.length > 0 ? notes.join(' ') : null;
};

/** The models that can be chosen for a task of this role, those of the preferred account first. Not those of an account that nothing starts on. */
export const choicesOf = (read: Reader, { bindings }: Role): { alias: string; model: ModelInfo }[] =>
  bindings
    .filter(({ model }) => model === AUTO_MODEL)
    .toSorted((a, b) => a.rank - b.rank)
    .flatMap(({ accountId }) => {
      const account = read.account(accountId);
      return account?.enabled && account.status === 'ready' ? account.models.map(model => ({ alias: account.alias, model })) : [];
    });

/** What an agent is told. The older ones cost it tokens to read and are rarely the better choice, but the owner can choose them. */
export const latestOf = (choices: { alias: string; model: ModelInfo }[]): { alias: string; model: ModelInfo }[] => choices.filter(({ model }) => !model.isOlder);

/** Refuses a model that would never be used, in words that tell an agent what to do instead. */
export const needChoice = (read: Reader, projectId: Id, roleName: string, model: string): void => {
  const role = need(read.role(projectId, roleName), 'role');
  const ids = [...new Set(choicesOf(read, role).map(choice => choice.model.id))];
  if (ids.includes(model)) return;
  if (!role.bindings.some(binding => binding.model === AUTO_MODEL)) {
    throw new OrcError('invalid', `The role "${roleName}" has fixed models, so a task can't choose one. Leave out "model"`);
  }
  if (ids.length === 0) throw new OrcError('invalid', `No account of the role "${roleName}" has models to choose from at the moment. Leave out "model"`);
  const latest = [...new Set(latestOf(choicesOf(read, role)).map(choice => choice.model.id))];
  throw new OrcError('invalid', `The role "${roleName}" has no model "${model}". Use one of these or leave out "model": ${latest.join(', ')}`);
};

/** The levels that can be chosen for a task of this role, by the models they belong to. Empty where the role has a fixed effort. */
export const effortsOf = (read: Reader, { bindings }: Role): { model: ModelInfo; levels: EffortLevel[] }[] =>
  bindings
    .filter(({ effort }) => effort === AUTO_EFFORT)
    .toSorted((a, b) => a.rank - b.rank)
    .flatMap(({ accountId, model: choice }) => {
      const account = read.account(accountId);
      if (!account?.enabled || account.status !== 'ready') return [];
      return modelsBehind(choice, account.models).flatMap(model => (model.efforts?.length ? [{ model, levels: model.efforts }] : []));
    });

/** As `needChoice`, for an effort. One that only some of the models take is allowed: with another one the usual effort runs. */
export const needEffort = (read: Reader, projectId: Id, roleName: string, effort: string): void => {
  const role = need(read.role(projectId, roleName), 'role');
  const levels = mergeEfforts(effortsOf(read, role).map(choice => choice.levels)).map(({ id }) => id);
  if (levels.includes(effort)) return;
  if (!role.bindings.some(binding => binding.effort === AUTO_EFFORT)) {
    throw new OrcError('invalid', `The role "${roleName}" has a fixed effort, so a task can't choose one. Leave out "effort"`);
  }
  if (levels.length === 0) throw new OrcError('invalid', `No account of the role "${roleName}" has levels of effort to choose from at the moment. Leave out "effort"`);
  throw new OrcError('invalid', `The role "${roleName}" has no effort "${effort}". Use one of these or leave out "effort": ${levels.join(', ')}`);
};
