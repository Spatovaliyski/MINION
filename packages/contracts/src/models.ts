import { z } from 'zod';
import type { Id } from './common.ts';
import type { RoleBinding } from './roles.ts';

/** How long a model thinks before it answers. The providers name the levels, and add new ones. */
export const effortSchema = z.string().regex(/^[a-z]{1,20}$/);

/** One model an account can use, as its provider lists it. */
export const modelInfoSchema = z.object({
  /** What the provider's program takes. An alias where the provider prefers one, such as 'opus'. */
  id: z.string().trim().min(1).max(100),
  name: z.string().min(1).max(100),
  /** What it is good for, in the provider's words. Empty when it says nothing. */
  description: z.string().max(500),
  /** The provider uses this one when nobody chooses. At most one, and none when it doesn't say. */
  isDefault: z.boolean(),
  /** A newer one took its place, so it is offered apart from the others. Left out: no. */
  isOlder: z.boolean().optional(),
  /** The levels of effort it takes, lowest first. Empty: none. Left out: the provider doesn't say. */
  efforts: z.array(effortSchema).max(10).optional(),
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;

/** The Manager chooses for each task. No provider has a model of this name. */
export const AUTO_MODEL = 'auto';

/** The model of one account in one role: an id, AUTO_MODEL, or null for the provider's own choice. */
export const modelChoiceSchema = z.string().trim().min(1).max(100).nullable();
export type ModelChoice = z.infer<typeof modelChoiceSchema>;

/**
 * What a turn really runs with; null is the provider's own choice. `taskModel` counts only for
 * AUTO_MODEL and only on an account that has it: a role can fall back to another provider, which
 * doesn't know the name. Everything that starts, schedules or shows work asks here.
 */
export const modelFor = (choice: ModelChoice, taskModel: string | null, models: readonly Pick<ModelInfo, 'id'>[]): string | null => {
  if (choice !== AUTO_MODEL) return choice;
  return models.some(({ id }) => id === taskModel) ? taskModel : null;
};

/**
 * The model of a task's next turn, for whoever shows it. On its account when it has one. Before
 * that, the chosen one if an account on AUTO_MODEL has it, because the scheduler prefers that one.
 */
export const modelOfTask = (
  { accountId, model }: { accountId: Id | null; model: string | null },
  bindings: readonly RoleBinding[],
  modelsOf: (accountId: Id) => readonly Pick<ModelInfo, 'id'>[],
): string | null => {
  const resolve = (binding: RoleBinding): string | null => modelFor(binding.model, model, modelsOf(binding.accountId));
  if (accountId === null) return bindings.some(binding => binding.model === AUTO_MODEL && resolve(binding) !== null) ? model : null;
  const own = bindings.find(binding => binding.accountId === accountId);
  // Taken off the role while its turn was being prepared: nobody chooses for it any more.
  return own ? resolve(own) : null;
};

/**
 * The effort a turn really runs with; undefined leaves it to the provider. A level that the model
 * doesn't take is left out: the Manager may choose the model, and a role can fall back to another
 * provider. `model` as `modelFor` gives it.
 */
export const effortFor = (effort: string | undefined, model: string | null, models: readonly Pick<ModelInfo, 'id' | 'isDefault' | 'efforts'>[]): string | undefined => {
  if (effort === undefined) return undefined;
  const used = models.find(entry => (model === null ? entry.isDefault : entry.id === model));
  return used?.efforts && !used.efforts.includes(effort) ? undefined : effort;
};
