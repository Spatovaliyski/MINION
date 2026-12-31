import { z } from 'zod';
import { idSchema, msSchema, shaSchema } from './common.ts';

/** Commits that are named one by one before a push. The rest is only counted. */
export const MAX_PUSH_COMMITS = 100;

/**
 * no_remote: the repository has none. no_upstream: the base branch follows no branch of one. address:
 * MINION doesn't push there, such as to a folder inside the project or to several places at once.
 */
export const pushSetupProblemSchema = z.enum(['no_remote', 'no_upstream', 'address']);
export type PushSetupProblem = z.infer<typeof pushSetupProblemSchema>;

/**
 * Why a push did nothing. remote_ahead: the remote has commits that aren't here. refused: the remote said
 * no. changed: more would go online than was shown, or to another place. Only `unreachable` and `timeout` can go away by themselves.
 */
export const pushProblemSchema = z.enum([
  ...pushSetupProblemSchema.options,
  'remote_ahead',
  'refused',
  'unknown_host',
  'sign_in',
  'not_found',
  'unreachable',
  'timeout',
  'changed',
  'failed',
]);
export type PushProblem = z.infer<typeof pushProblemSchema>;

/** Where the base branch goes. Never carries a sign-in that the address may have. */
export const pushRemoteSchema = z.object({
  /** "GitHub" only when it is that. Otherwise the host, or for a folder the name of the remote. */
  name: z.string(),
  /** For people, such as github.com/owner/project. */
  address: z.string(),
  /** The branch there. */
  branch: z.string(),
});
export type PushRemote = z.infer<typeof pushRemoteSchema>;

export const pushCommitSchema = z.object({
  sha: shaSchema,
  title: z.string(),
  /** The merged task it came with. Null: MINION didn't make it. */
  taskId: idSchema.nullable(),
});
export type PushCommit = z.infer<typeof pushCommitSchema>;

/** The commits that would go online. */
export const pushListSchema = z.object({
  /** Where the remote was, as far as this computer knows. Null when its branch doesn't exist yet. */
  fromSha: shaSchema.nullable(),
  count: z.number().int().nonnegative(),
  /** Those that MINION didn't make. */
  others: z.number().int().nonnegative(),
  /** Newest first, MAX_PUSH_COMMITS at most. */
  commits: z.array(pushCommitSchema),
});
export type PushList = z.infer<typeof pushListSchema>;

/**
 * Why the owner is asked. manager: the Manager asked. mixed: it did, and a task may be pushed without
 * asking, but others are among the commits. own_commits: "Push by itself", with commits MINION didn't make.
 * moved: approved with a merge, but more has come since. changed: allowed before, but the remote isn't
 * where it was.
 */
export const pushWhySchema = z.enum(['manager', 'mixed', 'own_commits', 'moved', 'changed']);
export type PushWhy = z.infer<typeof pushWhySchema>;

export const pushFailureSchema = z.object({
  problem: pushProblemSchema,
  /** What the remote or Git said, without any sign-in. Text of others: show it as plain text. */
  detail: z.string().nullable(),
  at: msSchema,
});
export type PushFailure = z.infer<typeof pushFailureSchema>;

export const pushViewSchema = z.object({
  remote: pushRemoteSchema.nullable(),
  /** Set exactly when `remote` is null. */
  problem: pushSetupProblemSchema.nullable(),
  /** The newest commit of the base branch. A push takes exactly this one, however far the branch has moved since. */
  headSha: shaSchema.nullable(),
  list: pushListSchema,
  /** The merged tasks whose work is only on this computer. */
  taskIds: z.array(idSchema),
  /** retrying: the remote couldn't be reached, and it is tried again. */
  state: z.enum(['idle', 'pushing', 'retrying', 'failed']),
  failure: pushFailureSchema.nullable(),
});
export type PushView = z.infer<typeof pushViewSchema>;

/** Exactly what the owner was shown, and so all that may go online: the commits after `fromSha` up to `headSha`, to this place. */
export const pushChoiceSchema = z.strictObject({ headSha: shaSchema, fromSha: shaSchema.nullable(), remote: pushRemoteSchema });
export type PushChoice = z.infer<typeof pushChoiceSchema>;
