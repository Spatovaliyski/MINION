/**
 * The two other ways to get a project, beside a Git repository that is already there: cloning one,
 * and making one out of a folder. Both end in a folder that `addProject` takes.
 */
import { z } from 'zod';
import { idSchema } from './common.ts';

export const cloneProblemSchema = z.object({
  /**
   * address: not one that can be cloned from. credentials: it carries a password or token.
   * folder: the folder to put it in can't be used. name: not a name for a folder. exists: there is
   * something of that name already. sign_in: the server wants to know who asks, and the owner's own
   * Git can't tell it without a prompt. unknown_host: SSH has never seen this server.
   */
  reason: z.enum(['address', 'credentials', 'folder', 'name', 'exists', 'sign_in', 'unknown_host', 'not_found', 'unreachable', 'failed']),
  /** Git's own last line, without names or secrets from the address. Only where the reason says too little. */
  detail: z.string().nullable(),
});
export type CloneProblem = z.infer<typeof cloneProblemSchema>;

export const clonePhaseSchema = z.enum(['connecting', 'receiving', 'resolving', 'checking_out']);
export type ClonePhase = z.infer<typeof clonePhaseSchema>;

/** One clone at a time. It goes on when the page is closed. A stopped one is gone without a trace. */
export const cloneSchema = z.object({
  id: idSchema,
  /** Where the project is, or will be. Nothing is there before `done`. */
  folder: z.string(),
  /** What was asked for, so that a page that comes back can show it. An address never has a password. */
  address: z.string(),
  parent: z.string(),
  name: z.string(),
  state: z.enum(['cloning', 'done', 'failed']),
  phase: clonePhaseSchema,
  /** Of this phase. Null where Git doesn't say. */
  percent: z.number().int().min(0).max(100).nullable(),
  problem: cloneProblemSchema.nullable(),
});
export type CloneView = z.infer<typeof cloneSchema>;

export const leftOutReasonSchema = z.enum([
  /** Its name says that it probably holds a key or password. */
  'secret',
  'large',
  /** A folder that a tool fills, such as node_modules. */
  'dependencies',
  /** A Git repository of its own. */
  'repository',
  /** A link that leads out of the folder. */
  'link',
  /** By a .gitignore that is there already. */
  'ignored',
]);
export type LeftOutReason = z.infer<typeof leftOutReasonSchema>;

/** What a first commit of a folder would hold. Looking changes nothing in the folder. */
export const firstCommitSchema = z.object({
  folder: z.string(),
  /** Of exactly this list. Sent back with the yes, so that nothing else is committed. */
  fingerprint: z.string(),
  /** Without the large files. */
  files: z.object({ count: z.number().int().nonnegative(), bytes: z.number().nonnegative(), paths: z.array(z.string()) }),
  /** A folder is one entry, ending in a slash. Only a list of many thousands is cut; `count` is complete. */
  leftOut: z.array(z.object({ why: leftOutReasonSchema, count: z.number().int().positive(), bytes: z.number().nonnegative(), paths: z.array(z.string()) })),
});
export type FirstCommitPreview = z.infer<typeof firstCommitSchema>;
