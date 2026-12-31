import { z } from 'zod';
import { msSchema, shaSchema } from './common.ts';

const lines = z.array(z.string().max(2000)).max(50);

/** What an agent records about its own work. */
export const handoffInputSchema = z.strictObject({
  goal: z.string().max(4000).describe('What this task is meant to achieve'),
  decisions: lines.describe('Decisions made, each with its reason'),
  done: lines.describe('Work that is finished'),
  checks: lines.describe('Checks you ran and their real results'),
  remaining: lines.describe('Steps that are left'),
  risks: lines.describe('Open risks and anything uncertain'),
});
export type HandoffInput = z.infer<typeof handoffInputSchema>;

/** The daemon can always write one itself, because an agent at its limit no longer can. */
export const handoffSchema = z.object({
  ...handoffInputSchema.shape,
  commits: z.array(z.object({ sha: shaSchema, subject: z.string() })),
  by: z.enum(['agent', 'system']),
  at: msSchema,
});
export type Handoff = z.infer<typeof handoffSchema>;
