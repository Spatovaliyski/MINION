import { rmSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskRecord } from '@orc/contracts';
import { asideOf } from '@orc/git';
import type { Core } from '../core.ts';
import { isOver } from '../tasks/steps.ts';
import { namesIn } from './diskTree.ts';

type Files = Pick<Core, 'store' | 'dataDir'>;

/** `prepare` in tasks/workspace.ts writes one for each task that ever had a folder. */
const setupFolders = (dataDir: string) => ({ notes: path.join(dataDir, 'setup'), logs: path.join(dataDir, 'logs', 'setup') });
const taskIn = ({ store }: Files, file: string): TaskRecord | null => store.read.task(path.parse(file).name);

/** Lists leave out the tasks of removed projects, but their folders are still there. */
const tasksWithFolder = async (core: Files): Promise<TaskRecord[]> => {
  const noted = (await namesIn(setupFolders(core.dataDir).notes)).map(name => taskIn(core, name));
  const all = [...core.store.read.tasks({}), ...noted].filter(task => task !== null);
  return [...new Map(all.map(task => [task.id, task])).values()];
};

/** merging/folders.ts writes one small file for each check folder. */
const checkFolders = async (dataDir: string): Promise<string[]> => {
  const folder = path.join(dataDir, 'checks');
  const found: string[] = [];
  for (const name of await namesIn(folder)) {
    try {
      const { dir } = JSON.parse(await readFile(path.join(folder, name), 'utf8')) as { dir?: unknown };
      if (typeof dir === 'string') found.push(dir);
    } catch {
      // Just being written, or the check is over.
    }
  }
  return found;
};

/**
 * The folders of tasks and checks. Outside the data folder only those that the app has noted down:
 * the owner may keep anything else beside them.
 */
export const taskFolders = async (core: Files): Promise<string[]> => {
  const own = path.join(core.dataDir, 'worktrees');
  const inside = (await namesIn(own)).map(name => path.join(own, name));
  const ofTasks = (await tasksWithFolder(core)).flatMap(({ worktree }) => (worktree === null ? [] : [worktree, asideOf(worktree)]));
  const all = [...inside, ...ofTasks, ...(await checkFolders(core.dataDir))].map(dir => path.resolve(dir));
  // The same folder can be written in two ways where the case of letters doesn't matter.
  return [...new Map(all.map(dir => [dir.toLowerCase(), dir])).values()];
};

/**
 * Deletes what is noted about the setup of folders that no longer exist: a new folder for the same
 * task needs a new setup in any case. The log stays until the task is over. Returns the bytes.
 */
export const cleanSetupFiles = async (core: Files, signal: AbortSignal): Promise<{ notes: number; logs: number }> => {
  const { notes, logs } = setupFolders(core.dataDir);
  const clean = async (folder: string, isUnneeded: (task: TaskRecord) => boolean): Promise<number> => {
    let bytes = 0;
    for (const name of await namesIn(folder)) {
      signal.throwIfAborted();
      const file = path.join(folder, name);
      const size = (await lstat(file).catch(() => null))?.size ?? 0;
      const task = taskIn(core, name);
      if (!task || task.worktree !== null || !isUnneeded(task)) continue;
      try {
        // At once, so that the task can't get a new folder in between.
        rmSync(file);
        bytes += size;
      } catch {
        // Somebody reads it. The next cleanup gets it.
      }
    }
    return bytes;
  };
  return { notes: await clean(notes, () => true), logs: await clean(logs, isOver) };
};

