import { z } from 'zod';
import { gateStatusSchema, idSchema, msSchema, providerIdSchema } from './common.ts';
import { jobKindSchema } from './link.ts';
import { todoListSchema } from './todo.ts';
import { timelineItemSchema } from './views.ts';

/**
 * What a helper shows its own owner of the work that it does for other computers. Only to look at: the main decides, and the helper has
 * no route that changes any of it. It is kept in memory and never in an event, because those are stored.
 */

/** finishing: the agent or the checks are done, and the main gets the result. waiting: for an answer that only the main can give. */
export const lentStateSchema = z.enum(['preparing', 'working', 'checking', 'waiting', 'finishing', 'ended']);
export type LentState = z.infer<typeof lentStateSchema>;
/** limit: the account was used up. stopped: the main or this computer ended it before it was done. */
export const lentEndSchema = z.enum(['done', 'failed', 'limit', 'stopped']);
export type LentEnd = z.infer<typeof lentEndSchema>;

export const lentWorkSchema = z.object({
  /** Of the main. Only together with the job it names something: two mains can use the same id. */
  machineId: idSchema,
  jobId: idSchema,
  kind: jobKindSchema,
  /** The name of the main, as this computer shows it. This and all other text comes from the other computer: show it as plain text only. */
  givenBy: z.string(),
  project: z.string(),
  /** Null for checks, and when the main didn't say it. */
  title: z.string().nullable(),
  /** As people call it. Null for checks. */
  role: z.string().nullable(),
  /** The one here that the agent uses. Null for checks. */
  account: z.object({ alias: z.string(), provider: providerIdSchema }).nullable(),
  /** In the order they run. `status` null: not begun. Empty for a task. */
  checks: z.array(z.object({ name: z.string(), status: gateStatusSchema.nullable() })),
  state: lentStateSchema,
  /** Of `waiting`: what was asked. */
  waitsFor: z.string().nullable(),
  startedAt: msSchema,
  endedAt: msSchema.nullable(),
  /** Of `ended`. */
  end: lentEndSchema.nullable(),
});
export type LentWork = z.infer<typeof lentWorkSchema>;

/** `ended`: the newest first. */
export const lentWorkListSchema = z.object({ running: z.array(lentWorkSchema), ended: z.array(lentWorkSchema) });
export type LentWorkList = z.infer<typeof lentWorkListSchema>;

export const lentWorkPageSchema = z.object({
  work: lentWorkSchema,
  /** Of kind `turn`. Null before the agent has begun, and for checks. */
  turn: timelineItemSchema.nullable(),
  /** Texts and tools that are new or have changed since `after`, the oldest first. */
  steps: z.array(timelineItemSchema),
  /** Everything with a lower `seq` is no longer kept. */
  firstSeq: z.number().int().positive(),
  /** Something from the beginning is missing. */
  isCut: z.boolean(),
  todo: todoListSchema.nullable(),
  /** What to pass as `after` the next time. */
  revision: z.number().int().nonnegative(),
});
export type LentWorkPage = z.infer<typeof lentWorkPageSchema>;
