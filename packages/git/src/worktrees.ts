import { lstat, rename } from 'node:fs/promises';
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
