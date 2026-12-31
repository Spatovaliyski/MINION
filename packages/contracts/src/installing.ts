/** Installing the programs of the agents, which the owner starts with one click. */
import { z } from 'zod';
import { idSchema, providerIdSchema } from './common.ts';

/**
 * unreachable: the download did not start or broke off. changed: what came is not what this app was
 * tested with, and nothing of it was started. disk: not enough room. broken: it doesn't start here.
 */
export const installProblemSchema = z.enum(['unreachable', 'changed', 'disk', 'broken', 'failed']);
export type InstallProblem = z.infer<typeof installProblemSchema>;

export const installPhaseSchema = z.enum(['downloading', 'unpacking', 'testing']);
export type InstallPhase = z.infer<typeof installPhaseSchema>;

/** One at a time. It goes on when the page is closed. A stopped one is gone without a trace. */
export const installSchema = z.object({
  id: idSchema,
  name: providerIdSchema,
  version: z.string(),
  state: z.enum(['installing', 'done', 'failed']),
  phase: installPhaseSchema,
  receivedBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().positive(),
  problem: installProblemSchema.nullable(),
});
export type InstallView = z.infer<typeof installSchema>;
