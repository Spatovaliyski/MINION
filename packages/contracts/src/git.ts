import { z } from 'zod';
import { shaSchema, type Sha } from './common.ts';

export const diffFileSchema = z.object({
  path: z.string(),
  status: z.enum(['A', 'M', 'D', 'R']),
  /** Set for renames. */
  oldPath: z.string().nullable(),
  /** Null for binary files. */
  added: z.number().int().nullable(),
  removed: z.number().int().nullable(),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

/** One page of a diff. `files` is always the complete list; only the patch is split up. */
export const diffPageSchema = z.object({
  baseSha: shaSchema,
  headSha: shaSchema,
  files: z.array(diffFileSchema),
  patch: z.string(),
  nextCursor: z.string().nullable(),
});
export type DiffPage = z.infer<typeof diffPageSchema>;

export type FfResult =
  | { ok: true }
  | { ok: false; why: 'base_moved'; actual: Sha }
  /** The owner's own checkout has uncommitted work in these files. Nothing was changed. */
  | { ok: false; why: 'dirty_checkout'; files: string[]; checkout: string };

/**
 * Writes are serialized per repository. Nothing here stashes, resets or forces, and nothing touches
 * uncommitted work in the owner's checkout. Nothing here pushes either: only `Git.push` of packages/git
 * does, with the owner's permission.
 */
export interface GitPort {
  /** Null when the path isn't inside a repository. */
  inspect(path: string): Promise<{ root: string; currentBranch: string | null; branches: string[] } | null>;
  head(cwd: string, ref?: string): Promise<Sha>;
  /** Null when the file doesn't exist at that commit. */
  readFileAt(repo: string, sha: Sha, path: string): Promise<string | null>;

  /** Reuses the branch when it exists, so a task keeps its commits. */
  addWorktree(repo: string, dir: string, branch: string, base: Sha): Promise<void>;
  /** Never removes a dirty worktree: `removed` is then false. Commit first. The branch stays. */
  removeWorktree(repo: string, dir: string): Promise<{ removed: boolean; dirty: boolean }>;

  /** A clean checkout of exactly this commit, on no branch. Agents never get to write in it. */
  addCheckWorktree(repo: string, dir: string, sha: Sha): Promise<void>;
  /**
   * Removes a check worktree with everything the gates left in it. Refuses a folder that is on a
   * branch, so it can never delete an agent's work. False while a program still holds it open.
   */
  removeCheckWorktree(repo: string, dir: string): Promise<boolean>;
  /**
   * Puts a worktree back on no branch, at `sha`, without touching its files. `gitDir` is its folder
   * inside the repository's own, because the worktree itself may no longer lead there.
   */
  leaveBranch(repo: string, gitDir: string, sha: Sha): Promise<void>;
  /** New worktrees then leave files out, without a word in Git's status. */
  isSparse(repo: string): Promise<boolean>;
  /**
   * Copies files that Git ignores, such as `.env`, from the owner's checkout. Leaves out what is
   * tracked, a link, outside the repository or already there, and returns what it copied.
   * Entries are plain relative paths, no patterns.
   */
  copyIgnored(repo: string, dir: string, files: readonly string[]): Promise<{ copied: string[]; skipped: { path: string; why: string }[] }>;

  status(cwd: string): Promise<{ dirty: string[] }>;
  /**
   * Commits everything in the worktree with the repository's hooks off. Null when nothing changed.
   * Also completes a merge that `mergeBaseInto` left open.
   */
  commitAll(cwd: string, message: string): Promise<Sha | null>;
  /**
   * On a conflict the merge is aborted and the worktree is as it was, unless `keepConflicts` is
   * set: then the merge stays open with the conflict markers in the files. A worker returned for
   * a conflict needs that. It can only edit files, and without the open merge the same conflict
   * would come back however well it resolved it.
   */
  mergeBaseInto(cwd: string, base: Sha, options?: { keepConflicts?: boolean }): Promise<{ ok: true; sha: Sha } | { ok: false; conflicts: string[] }>;
  /** Moves `branch` only if it still is at `from`, through the owner's checkout when it is checked out there. */
  fastForward(repo: string, branch: string, from: Sha, to: Sha): Promise<FfResult>;

  isAncestor(repo: string, ancestor: Sha, descendant: Sha): Promise<boolean>;
  /** Null when the commits share no history. */
  mergeBase(repo: string, a: Sha, b: Sha): Promise<Sha | null>;
  /** Commits of `sha` whose change `base` has in no form, so also not after a rebase. Oldest first. */
  missingFrom(repo: string, base: Sha, sha: Sha): Promise<{ sha: Sha; subject: string }[]>;
  /** Newest first. Used for handoffs. */
  log(repo: string, from: Sha, to: Sha, limit: number): Promise<{ sha: Sha; subject: string }[]>;
  /**
   * `cursor` comes from the previous page of the same diff. `pageChars`: the most characters of patch
   * on this page, for a reader with less room than the page of the owner has.
   */
  diff(repo: string, from: Sha, to: Sha, options?: { path?: string; cursor?: string; pageChars?: number }): Promise<DiffPage>;
}
