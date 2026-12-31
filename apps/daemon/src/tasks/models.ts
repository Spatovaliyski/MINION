import { AUTO_MODEL, effortFor, modelOfTask, OrcError, type Id, type ModelInfo, type Reader, type Role, type TaskView } from '@orc/contracts';
import { need } from '../emit.ts';

const resolve = (read: Reader, bindings: Role['bindings'], accountId: Id | null, model: string | null): string | null =>
  modelOfTask({ accountId, model }, bindings, id => read.account(id)?.models ?? []);

/** What a turn on this account runs with. */
export const modelOfTurn = (read: Reader, role: Role, accountId: Id, taskModel: string | null): string | null =>
  resolve(read, role.bindings, accountId, taskModel);

/** The effort of a turn on this account, with the model that `modelOfTurn` gives. */
export const effortOfTurn = (read: Reader, role: Role, accountId: Id, model: string | null): string | undefined =>
  effortFor(role.bindings.find(binding => binding.accountId === accountId)?.effort, model, read.account(accountId)?.models ?? []);

/** For a task that somebody chose a model for: the one its next turn really gets, and the chosen one where that is another. */
export const modelFacts = (read: Reader, { projectId, role, accountId, model }: TaskView): { model: string | null; chosenModelNotUsed: string | null } => {
  const used = model === null ? null : resolve(read, read.role(projectId, role)?.bindings ?? [], accountId, model);
  return { model: used, chosenModelNotUsed: used === model ? null : model };
};

/** The open conversation of this task stays on its account, so a model of another one doesn't count for now. Null when it does. */
export const whyNotUsed = (read: Reader, taskId: Id): string | null => {
  const task = need(read.taskView(taskId), 'task');
  const { chosenModelNotUsed } = modelFacts(read, task);
  if (chosenModelNotUsed === null || task.accountId === null) return null;
  const alias = read.account(task.accountId)?.alias ?? 'its account';
  return `This task has begun on "${alias}", which doesn't use "${chosenModelNotUsed}" for it. The model counts only if the task moves to an account that has it.`;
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
