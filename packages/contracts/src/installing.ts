/** Installing Git and the programs of the agents, which the owner starts with one click. */
import { z } from 'zod';
import { idSchema, providerIdSchema } from './common.ts';

/**
 * unreachable: the download did not start or broke off. changed: what came is not what this app was
 * tested with, and nothing of it was started. disk: not enough room. broken: it doesn't start here.
 */
export const installProblemSchema = z.enum(['unreachable', 'changed', 'disk', 'broken', 'failed']);
export type InstallProblem = z.infer<typeof installProblemSchema>;

/** system: the system installs it in a window of its own, which the owner has to answer. */
export const installPhaseSchema = z.enum(['downloading', 'unpacking', 'testing', 'system']);
export type InstallPhase = z.infer<typeof installPhaseSchema>;

/** What this app can install. */
export const installableSchema = z.enum(['git', ...providerIdSchema.options]);
export type InstallableName = z.infer<typeof installableSchema>;

/** Both are null where the system brings the program: it alone knows which version, and how large. */
export const packageSchema = z.object({ version: z.string().nullable(), downloadBytes: z.number().int().positive().nullable() });
export type ProgramPackage = z.infer<typeof packageSchema>;

/** One at a time. It goes on when the page is closed. A stopped one is gone without a trace. */
export const installSchema = z.object({
  id: idSchema,
  name: installableSchema,
  version: z.string().nullable(),
  state: z.enum(['installing', 'done', 'failed']),
  phase: installPhaseSchema,
  receivedBytes: z.number().int().nonnegative(),
  /** Null in the phase `system`. */
  totalBytes: z.number().int().positive().nullable(),
  problem: installProblemSchema.nullable(),
});
export type InstallView = z.infer<typeof installSchema>;
