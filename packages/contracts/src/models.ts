import { z } from 'zod';
import type { Id } from './common.ts';
import type { RoleBinding } from './roles.ts';

/** The id of a level: how long a model thinks before it answers. The providers name the levels, and add new ones. */
export const effortSchema = z.string().regex(/^[a-z0-9][\w.-]{0,39}$/i);

/** One level as its provider names it. Outside text, so every part has a limit. */
export const effortLevelSchema = z.object({
  id: effortSchema,
  name: z.string().min(1).max(40),
  /** What it is good for or what it costs, in the provider's words. Left out when it says nothing. */
  description: z.string().min(1).max(200).optional(),
  /** Only what the provider says about it for this very model: what it uses by itself, or what it advises. */
  mark: z.enum(['default', 'recommended']).optional(),
});
export type EffortLevel = z.infer<typeof effortLevelSchema>;
export const MAX_EFFORT_LEVELS = 20;

/** For a level that nobody has named: 'very-high' is "Very high". */
export const readableEffort = (id: string): string => {
  const words = id.replace(/[-_.]+/g, ' ').trim() || id;
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The Manager chooses for each task. No level can have this id, because `effortSchema` allows no '@'. */
export const AUTO_EFFORT = '@auto';

/** The effort of one account in one role: a level or AUTO_EFFORT. Left out where it is used: as the provider usually does. */
export const effortChoiceSchema = z.union([effortSchema, z.literal(AUTO_EFFORT)]);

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
  /** The levels of effort it takes, in the provider's order. Empty: none. Left out: the provider doesn't say. */
  efforts: z.array(effortLevelSchema).max(MAX_EFFORT_LEVELS).optional(),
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

type Efforts = Pick<ModelInfo, 'id' | 'isDefault' | 'efforts'>;

/** The models that a choice can lead to. All of them for Auto, and for a usual one that the provider doesn't name. */
export const modelsBehind = <M extends Efforts>(choice: ModelChoice, models: readonly M[]): readonly M[] => {
  if (choice === AUTO_MODEL) return models;
  if (choice !== null) return models.filter(({ id }) => id === choice);
  const usual = models.filter(({ isDefault }) => isDefault);
  return usual.length > 0 ? usual : models;
};

/** Every level of these lists once, in the order they share. A text or mark stays only when all lists with levels agree on it. */
export const mergeEfforts = (lists: readonly (readonly EffortLevel[])[]): EffortLevel[] => {
  const order: string[] = [];
  for (const list of lists) {
    list.forEach(({ id }, index) => {
      // Right behind the one it follows in its own list, so that a level only one model has doesn't end up last.
      if (!order.includes(id)) order.splice(order.indexOf(list[index - 1]?.id ?? '') + 1, 0, id);
    });
  }
  const filled = lists.filter(list => list.length > 0);
  return order.map(id => {
    const found = filled.map(list => list.find(level => level.id === id));
    const names = [...new Set(found.flatMap(level => level?.name ?? []))];
    const agreed = <K extends 'description' | 'mark'>(key: K): EffortLevel[K] => (found.every(level => level?.[key] === found[0]?.[key]) ? found[0]?.[key] : undefined);
    const [description, mark] = [agreed('description'), agreed('mark')];
    return { id, name: names.join(' / '), ...(description !== undefined && { description }), ...(mark !== undefined && { mark }) };
  });
};

/**
 * The effort a turn really runs with; undefined leaves it to the provider. `taskEffort` counts only
 * for AUTO_EFFORT. A level that the model doesn't take is left out: the Manager may choose the
 * model, and a role can fall back to another provider. `model` as `modelFor` gives it. Everything
 * that starts or shows work asks here.
 */
export const effortFor = (choice: string | undefined, taskEffort: string | null, model: string | null, models: readonly Efforts[]): string | undefined => {
  const isAuto = choice === AUTO_EFFORT;
  const effort = isAuto ? (taskEffort ?? undefined) : choice;
  if (effort === undefined) return undefined;
  const used = modelsBehind(model, models);
  const takes = used.some(({ efforts }) => efforts?.some(({ id }) => id === effort));
  // The owner chose a fixed one for this very account, so it stands while nothing is known. One of a task can be meant for another provider.
  const isUnknown = used.length === 0 || used.some(({ efforts }) => efforts === undefined);
  return takes || (!isAuto && isUnknown) ? effort : undefined;
};

/** The effort of a task's next turn, for whoever shows it, as `modelOfTask`. Null is the usual one. */
export const effortOfTask = (
  { accountId, model, effort }: { accountId: Id | null; model: string | null; effort: string | null },
  bindings: readonly RoleBinding[],
  modelsOf: (accountId: Id) => readonly Efforts[],
): string | null => {
  const resolve = (binding: RoleBinding): string | null => {
    const models = modelsOf(binding.accountId);
    return effortFor(binding.effort, effort, modelFor(binding.model, model, models), models) ?? null;
  };
  if (accountId === null) return bindings.some(binding => binding.effort === AUTO_EFFORT && resolve(binding) !== null) ? effort : null;
  const own = bindings.find(binding => binding.accountId === accountId);
  return own ? resolve(own) : null;
};

/** What a turn was started with. Kept with it, because the role and the task can change while it runs. */
export const turnSetupSchema = z.object({
  /** Null: the provider's own choice, as with the effort. */
  model: z.string().nullable(),
  effort: z.string().nullable(),
  /** What the provider says it really uses, where it does. This counts. */
  reported: z
    .object({
      model: z.string().min(1).max(100),
      /** Left out when the list of the account names it, or nobody knows it. */
      modelName: z.string().min(1).max(100).optional(),
      effort: effortSchema.optional(),
    })
    .optional(),
});
export type TurnSetup = z.infer<typeof turnSetupSchema>;
export type ReportedSetup = NonNullable<TurnSetup['reported']>;
