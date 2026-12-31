import { lstat, readdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { APP_SLUG, OrcError, type Platform } from '@orc/contracts';
import { parseWorktrees, type WorktreeEntry } from './parse.ts';
import { asideOf, folderKey, sameFolder } from './paths.ts';
import { WRITE_TIMEOUT_MS, type SafeSession, type Session } from './runner.ts';
import { hasConditionalInclude } from './safety.ts';

/** Git writes it into a new worktree and removes it when the files are complete. */
export const UNFINISHED = 'initializing';
/**
 * The lock of a check worktree. Being detached doesn't prove that a worktree is one of ours:
 * an agent's is detached too while it rebases. The lock is there from the first moment, and
 * keeps `git worktree prune` away.
 */
export const CHECK_LOCK = `${APP_SLUG}: check`;

/** Null when it isn't there. Any other reason is told, because the answer would only be a guess. */
const ifThere = async <T>(place: string, read: (place: string) => Promise<T>): Promise<T | null> => {
  try {
    return await read(place);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw new OrcError('busy', `Git's own data about the worktrees can't be read now: ${place} (${code})`);
  }
};
const readText = (file: string) => ifThere(file, place => readFile(place, 'utf8'));

export const createWorktrees = ({ platform, removeWaitMs }: { platform: Pick<Platform, 'removeDir'>; removeWaitMs: number }) => {
  const list = async (session: Session): Promise<WorktreeEntry[]> =>
    parseWorktrees((await session.run(['worktree', 'list', '--porcelain', '-z'])).stdout);

  const at = async (session: Session, dir: string): Promise<{ entry: WorktreeEntry; main: boolean } | null> => {
    for (const [i, entry] of (await list(session)).entries()) if (await sameFolder(entry.path, dir)) return { entry, main: i === 0 };
    return null;
  };

  /** A link leads somewhere else than the caller named, and a removal would follow it. */
  const requirePlace = async (dir: string) => {
    if (!path.isAbsolute(dir)) throw new OrcError('invalid', `Not an absolute path: ${dir}`);
    const info = await lstat(path.resolve(dir)).catch(() => null);
    if (info?.isSymbolicLink()) throw new OrcError('invalid', `This is a link, not a worktree: ${dir}`);
  };

  /** Forced, because the folder is already gone and Git could not check it any more. */
  const forget = (session: Session, entry: WorktreeEntry) =>
    session.run(['worktree', 'remove', '--force', ...(entry.locked === null ? [] : ['--force']), entry.path], { timeoutMs: WRITE_TIMEOUT_MS });

  /**
   * False when a program still uses the folder. On Windows the rename then fails as a whole,
   * whereas deleting would stop half way and leave a worktree that looks dirty.
   */
  const moveAside = async (dir: string, target: string): Promise<boolean> => {
    const giveUp = Date.now() + removeWaitMs;
    for (let delay = 50; ; delay = Math.min(delay * 2, 1000)) {
      try {
        await rename(dir, target);
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (!['EBUSY', 'EPERM', 'EACCES'].includes(code)) throw error;
        if (Date.now() + delay > giveUp) return false;
        await sleep(delay);
      }
    }
  };

  return {
    list,
    at,
    requirePlace,

    /**
     * The detached worktree in which `branch` is being rebased. A rebase moves its branch only at the
     * end, and fails there when the branch has moved in between. Read from the repository's own folder
     * and not in the worktrees: one that is being deleted has lost its .git long before Git forgets it.
     */
    rebasing: async (session: Session, all: readonly WorktreeEntry[], branch: string): Promise<WorktreeEntry | null> => {
      const detached = all.filter(entry => entry.detached);
      if (detached.length === 0) return null;
      const common = (await session.run(['rev-parse', '--path-format=absolute', '--git-common-dir'])).stdout.replace(/\r?\n$/, '');
      const linked = path.join(common, 'worktrees');
      const names = (await ifThere(linked, place => readdir(place))) ?? [];
      for (const gitDir of [common, ...names.map(name => path.join(linked, name))]) {
        const heads = [await readText(path.join(gitDir, 'rebase-merge', 'head-name')), await readText(path.join(gitDir, 'rebase-apply', 'head-name'))];
        if (!heads.some(head => head?.trim() === `refs/heads/${branch}`)) continue;
        // The main working tree has no such file, and Git lists it first. The path can be relative.
        const link = gitDir === common ? path.join(all[0]!.path, '.git') : await readText(path.join(gitDir, 'gitdir'));
        const dir = link === null ? null : path.dirname(path.resolve(gitDir, link.trim()));
        if (dir === null || (await folderKey(dir)) === null) continue;
        for (const entry of detached) if (await sameFolder(entry.path, dir)) return entry;
      }
      return null;
    },

    /**
     * Before a new worktree. Forgets an earlier one whose folder is gone or never got complete,
     * and returns the one that is still there.
     */
    makeRoom: async (session: SafeSession, dir: string): Promise<WorktreeEntry | null> => {
      await requirePlace(dir);
      if (hasConditionalInclude(session.config)) {
        throw new OrcError('rule_broken', "This repository's Git configuration uses includeIf, which can't be checked for a new worktree. Move it to your own Git configuration");
      }
      const here = await at(session, dir);
      if (!here) return null;
      if (here.main) throw new OrcError('conflict', `This is the project folder itself: ${dir}`);
      const present = (await folderKey(dir)) !== null;
      if (present && here.entry.locked !== UNFINISHED) return here.entry;
      // Nobody has worked in it yet: Git was stopped before all files were there.
      if (present) await platform.removeDir(dir, path.dirname(dir));
      await forget(session, here.entry);
      return null;
    },

    /**
     * Deletes the folder and then what Git knows about it. The caller has checked that it may.
     * False while a program uses it; Git still knows the worktree then, so another call finishes this.
     */
    remove: async (session: Session, dir: string, entry: WorktreeEntry): Promise<boolean> => {
      const aside = asideOf(dir);
      if (await at(session, aside)) throw new OrcError('conflict', `Another worktree is in the way: ${aside}`);
      const clear = () => platform.removeDir(aside, path.dirname(aside)).then(() => true, () => false);
      // What an earlier attempt left behind.
      if (!(await clear())) return false;
      if ((await folderKey(dir)) !== null && !((await moveAside(dir, aside)) && (await clear()))) return false;
      // A program that is still running can have written it anew.
      if ((await folderKey(dir)) !== null) return false;
      await forget(session, entry);
      return true;
    },
  };
};
