import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { OrcError, type Id, type Ms, type Sha, type TaskState } from '@orc/contracts';
import { worktreeDir, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { isDecidedHere } from '../emit.ts';
import { describeError } from '../log.ts';
import { emitTask } from '../tasks/steps.ts';

/** Between attempts to delete a folder that a program still uses. The last one repeats. */
const RETRY_MS: readonly Ms[] = [2_000, 10_000, 60_000, 600_000];

export interface Folders {
  /** A fresh checkout of exactly this commit, on no branch, where nobody has worked. */
  make(rootPath: string, sha: Sha): Promise<string>;
  /** Deletes one of them, in the background and as often as it takes. Resolves as soon as it is in nobody's way. */
  giveBack(dir: string): Promise<void>;
  /** The same for the worktree of a merged or closed task. One with uncommitted work is kept. */
  removeFinished(taskId: Id): void;
  /** Deletes what the last run of the app left. */
  start(): void;
  /** Ends the waiting between attempts. Resolves when the running ones are over. */
  stop(): Promise<void>;
}

/** What is known about a check worktree. */
interface Note {
  rootPath: string;
  dir: string;
  sha: Sha;
  /** Where Git keeps its data about this worktree. Null until that is complete, and then no gate has run yet. */
  gitDir: string | null;
}

/** Nobody needs their folder any more. One of a cancelled task may still hold work, so it goes in another way. */
const FINISHED: TaskState[] = ['merged', 'closed'];

export const createFolders = (core: Core, git: Git): Folders => {
  const { store, platform, clock, newId, log, dataDir } = core;
  /** One small file for each check worktree, so that a crash can't leave one that nobody knows. */
  const notes = path.join(dataDir, 'checks');
  const noteOf = (dir: string): string => path.join(notes, `${path.basename(dir)}.json`);
  const made = new Map<string, Note>();
  const jobs = new Set<Promise<void>>();
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;

  /** `attempt` answers whether it is done. */
  const persist = (what: Record<string, unknown>, attempt: () => Promise<boolean>, tries = 0): void => {
    // Whatever is left is deleted at the next start, so closing the app needn't wait for it.
    if (stopped) return;
    const job = (async () => {
      const done = await attempt().catch((error: unknown) => {
        if (tries === 0) log('warn', 'A folder could not be deleted yet', { ...what, ...describeError(error) });
        return false;
      });
      if (done || stopped) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        persist(what, attempt, tries + 1);
      }, RETRY_MS[tries] ?? RETRY_MS.at(-1));
      timer.unref();
      timers.add(timer);
    })().finally(() => jobs.delete(job));
    jobs.add(job);
  };

  const save = (note: Note): void => {
    made.set(note.dir, note);
    // On the disk before the worktree is, also when the power fails.
    writeFileSync(noteOf(note.dir), JSON.stringify(note), { flush: true });
  };

  /**
   * A gate that switches to a branch, for example to compare with main, and fails there leaves the
   * folder on it. Git then refuses to remove the folder, and to move that branch for any merge.
   */
  const detach = async ({ rootPath, gitDir, sha }: Note): Promise<void> => {
    if (gitDir === null) return;
    const head = path.join(gitDir, 'HEAD');
    if (!existsSync(head) || !readFileSync(head, 'utf8').startsWith('ref:')) return;
    await git.leaveBranch(rootPath, gitDir, sha);
  };

  const remove = (note: Note): void => {
    const { rootPath, dir } = note;
    persist({ dir }, async () => {
      await detach(note);
      // Its files first: Git keeps every other write in the repository waiting for as long as it deletes.
      await platform.removeDir(dir, path.dirname(dir));
      if (!(await git.removeCheckWorktree(rootPath, dir))) return false;
      rmSync(noteOf(dir), { force: true });
      return true;
    });
  };

  const readNote = (file: string): Note | null => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      // Cut off while it was written, and only after that is the worktree made. One that another
      // program keeps from being read now is still needed at the next start.
      if (error instanceof SyntaxError) rmSync(file, { force: true });
      else log('warn', 'A note about a check folder could not be read', { file, ...describeError(error) });
      return null;
    }
  };

  const removeFinished = (taskId: Id): void =>
    persist({ taskId }, async () => {
      const task = store.read.task(taskId);
      const project = task && store.read.project(task.projectId);
      if (!project || !FINISHED.includes(task.state) || task.worktree === null) return true;
      // Here the project can only be read. Looked at again, because it may come back.
      if (!isDecidedHere(store.read, project.id)) return false;
      const { removed, dirty } = await git.removeWorktree(project.rootPath, task.worktree);
      if (dirty) {
        log('warn', 'The folder of a finished task was kept, because it has uncommitted changes', { taskId, dir: task.worktree });
        return true;
      }
      if (!removed) return false;
      store.tx(w => {
        const at = clock();
        w.updateTask(taskId, { worktree: null }, at);
        emitTask(w, taskId, at);
      });
      return true;
    });

  return {
    make: async (rootPath, sha) => {
      const dir = worktreeDir(store.read.settings().machine.worktreesDir ?? path.join(dataDir, 'worktrees'), `check-${newId()}`);
      mkdirSync(notes, { recursive: true });
      const note: Note = { rootPath, dir, sha, gitDir: null };
      save(note);
      try {
        await git.addCheckWorktree(rootPath, dir, sha);
        // Asked now, because a gate can change what the folder itself says.
        const gitDir = /^gitdir: (.+)$/m.exec(readFileSync(path.join(dir, '.git'), 'utf8'))?.[1];
        save({ ...note, gitDir: gitDir ?? null });
      } catch (error) {
        made.delete(dir);
        remove(note);
        throw error;
      }
      return dir;
    },
    giveBack: async dir => {
      const note = made.get(dir);
      if (!note) return;
      made.delete(dir);
      // If this fails, it is repeated and reported together with the rest.
      await detach(note).catch(() => {});
      remove(note);
    },
    removeFinished,
    start: () => {
      mkdirSync(notes, { recursive: true });
      for (const name of readdirSync(notes)) {
        const note = readNote(path.join(notes, name));
        if (note) remove(note);
      }
      for (const task of store.read.tasks({ states: FINISHED })) if (task.worktree !== null) removeFinished(task.id);
    },
    stop: async () => {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      await Promise.all(jobs);
    },
  };
};
