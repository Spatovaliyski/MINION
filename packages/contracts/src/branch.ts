import { z } from 'zod';
import { idSchema, msSchema, shaSchema } from './common.ts';

/** What is known about the branch of a task. True for exactly these two commits, and counted again when one of them moves. */
export const branchFactsSchema = z.object({
  /** The last commit of the task. */
  headSha: shaSchema,
  /** The newest commit of the base branch at that time. */
  baseSha: shaSchema,
  /** What the task changes, without what came in from the base branch. At most `MAX_FACT_FILES`. */
  files: z.array(z.object({ path: z.string(), added: z.number().int().nullable(), removed: z.number().int().nullable() })),
  fileCount: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  ahead: z.number().int(),
  behind: z.number().int(),
  /** Files where the two would conflict now. */
  conflicts: z.array(z.string()),
});
export type BranchFacts = z.infer<typeof branchFactsSchema>;

/** The latest conflict of a task with the base branch, which its worker resolves or has resolved. */
export const taskConflictSchema = z.object({
  /** The commit of the task before the conflict. */
  headSha: shaSchema,
  baseSha: shaSchema,
  files: z.array(z.string()),
  /** The merged tasks that changed the same files. Empty when it was the owner or nobody knows. */
  with: z.array(idSchema),
  /** Somebody has reviewed `headSha`, so only what was resolved is new to them. */
  isReviewed: z.boolean(),
  at: msSchema,
});
export type TaskConflict = z.infer<typeof taskConflictSchema>;

/** Whether a task's `lastError` is about checks that did not pass. The daemon writes these words in `merging/outcomes.ts`. */
export const saysChecksFailed = (lastError: string): boolean => /^The checks? "/.test(lastError);
