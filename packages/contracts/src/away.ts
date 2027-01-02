import { z } from 'zod';
import { idSchema, msSchema } from './common.ts';

/** Who agreed to a merge. `nobody`: nobody had to, once its checks had passed. */
export const mergeYesSchema = z.object({
  by: z.enum(['owner', 'lead', 'reviewer', 'nobody']),
  /** In the words of the Manager or of the fresh review. */
  reason: z.string().nullable(),
});
export type MergeYes = z.infer<typeof mergeYesSchema>;

const row = { id: idSchema, at: msSchema, projectId: idSchema, taskId: idSchema, taskTitle: z.string() };

/** Something that was decided or done without the owner. Texts can be written by an agent: show them as plain text. */
export const awayItemSchema = z.discriminatedUnion('kind', [
  /** A command or another request of an agent. `nobody`: no answer came in time, so it was declined. */
  z.object({ ...row, kind: z.literal('request'), title: z.string(), did: z.enum(['allowed', 'declined']), by: z.enum(['lead', 'nobody']), reason: z.string().nullable() }),
  /** `by` null: it was merged before this was kept. */
  z.object({ ...row, kind: z.literal('merged'), by: mergeYesSchema.shape.by.nullable(), reason: z.string().nullable() }),
]);
export type AwayItem = z.infer<typeof awayItemSchema>;

/** `count`: all there are. `items`: the newest of them, newest first. */
export const awaySchema = z.object({ items: z.array(awayItemSchema), count: z.number().int().nonnegative() });
export type Away = z.infer<typeof awaySchema>;
/** How many of them are listed. */
export const MAX_AWAY_ITEMS = 100;
