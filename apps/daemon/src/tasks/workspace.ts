import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createSetup } from '@orc/gates';
import { type Git, taskBranch, worktreeDir, worktreeEnv } from '@orc/git';
import { OrcError, type Id, type Platform, type ProjectConfig, type ProjectRecord, type Sha, type TaskRecord } from '@orc/contracts';
import type { Core } from '../core.ts';
import { missingProgram } from '../machine/missing.ts';
import { redact } from '../redact.ts';
import { emitTask } from './steps.ts';
import { cutStart } from './text.ts';

const MAX_TAIL = 4000;
/** A program that a turn left behind may still write for a moment. */
const COMMIT_RETRIES_MS = [250, 1000, 3000];

/** The folders of tasks on one computer. */
export interface Workspace {
  /**
   * Where a report is written: the project's own folder, as for the Manager. Its agent can only read there, so
   * nothing has to be made, set up or cleaned away for it, and it sees what the owner sees.
   */
  forReading(project: ProjectRecord, taskId: Id, signal: AbortSignal): string | Promise<string>;
  /**
   * The folder a task is worked on in, complete with the files the owner chose and the project's
   * setup. Safe to repeat after a crash at any point: whatever is there already is kept. Throws
   * when it can't be made ready, and as soon as `signal` aborts.
   */
  prepare(project: ProjectRecord, taskId: Id, config: ProjectConfig, signal: AbortSignal): Promise<string>;
  /**
   * Stores what lies in the folder of a task on its branch. `headSha` is then the last commit of that branch in the
   * repository of this computer, whoever made it. `problem`: what its worker has to put right first. Null when the task has no folder.
   * `closing` aborts when the app closes, for a folder that is somewhere else.
   */
  commit(project: ProjectRecord, task: TaskRecord, message: string, closing: AbortSignal): Promise<{ headSha: Sha; problem: string | null } | null>;
}

const ifMissing = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
  throw error;
};

/**
 * Stores all that lies in a folder of an agent on its branch. Returns what its worker has to put right first, or null. The agent may have
 * made commits itself, so it is the branch that counts afterwards and not a commit from here.
 */
export const commitFolder = async (git: Pick<Git, 'commitAll'>, dir: string, branch: string, message: string): Promise<string | null> => {
  for (const wait of [...COMMIT_RETRIES_MS, null]) {
    try {
      await git.commitAll(dir, message, branch);
      return null;
    } catch (error) {
      if (error instanceof OrcError && error.code === 'busy' && wait !== null) {
        await sleep(wait);
        continue;
      }
      if (!(error instanceof OrcError) || !['rule_broken', 'busy'].includes(error.code)) throw error;
      return redact(error.message);
    }
  }
  return null;
};

export interface SetupRun {
  config: ProjectConfig;
  /** Says that the folder is ready. Outside of it. */
  readyFile: string;
  logPath: string;
  signal: AbortSignal;
}

/** Runs the setup command of a project in a new folder, once. */
export const createFolderSetup = (platform: Platform) => {
  const setup = createSetup({ platform });
  /**
   * Written when a folder is finished: a setup that was cut off leaves one that only looks ready.
   * Another folder in the same place, or another command, and everything has to be done again.
   */
  const stamp = async (dir: string, { setup: line }: ProjectConfig): Promise<string> => {
    const { ino, birthtimeMs } = await stat(dir);
    return JSON.stringify({ ino, birthtimeMs, setup: line });
  };
  return {
    isReady: async (dir: string, { config, readyFile }: Pick<SetupRun, 'config' | 'readyFile'>): Promise<boolean> => {
      const done = await readFile(readyFile, 'utf8').catch(ifMissing);
      return done !== null && done === (await stamp(dir, config).catch(ifMissing));
    },
    /** Throws with the end of its output when it fails. */
    run: async (dir: string, { config, readyFile, logPath, signal }: SetupRun): Promise<void> => {
      const result = await setup(config, { cwd: dir, env: { ...worktreeEnv }, logPath, signal });
      signal.throwIfAborted();
      if (result !== null && result.status !== 'passed') {
        const missing = result.status === 'failed' ? await missingProgram(platform, config.setup, dir) : null;
        if (missing !== null) throw new OrcError('rule_broken', missing);
        const how = result.status === 'timeout' ? `took longer than ${config.setupTimeoutSec} s` : result.exitCode === null ? 'failed' : `failed with exit code ${result.exitCode}`;
        const said = result.tail.trim() === '' ? 'It printed nothing.' : `The end of its output:\n${cutStart(result.tail.trimEnd(), MAX_TAIL)}`;
        throw new OrcError('rule_broken', `The setup command of the project ${how}. ${said}`);
      }
      await mkdir(path.dirname(readyFile), { recursive: true });
      await writeFile(readyFile, await stamp(dir, config));
    },
  };
};

export const createWorkspace = ({ store, platform, clock, dataDir }: Core, git: Git): Workspace => {
  const setup = createFolderSetup(platform);

  /** The names are chosen before anything is made, so that a crash can't leave a folder nobody knows. */
  const place = async (project: ProjectRecord, task: TaskRecord): Promise<{ dir: string; branch: string; base: Sha }> => {
    const dir = task.worktree ?? worktreeDir(store.read.settings().machine.worktreesDir ?? path.join(dataDir, 'worktrees'), task.id);
    const branch = task.branch ?? taskBranch(task.id, task.title);
    const base = task.baseSha ?? (await git.head(project.rootPath, project.baseBranch));
    store.tx(w => {
      const at = clock();
      w.updateTask(task.id, { worktree: dir, branch, baseSha: base }, at);
      emitTask(w, task.id, at);
    });
    return { dir, branch, base };
  };

  return {
    forReading: ({ rootPath }) => rootPath,
    prepare: async (project, taskId, config, signal) => {
      const task = store.read.task(taskId);
      if (!task) throw new OrcError('not_found', 'This task does not exist');
      const { dir, branch, base } = await place(project, task);
      const run = { config, readyFile: path.join(dataDir, 'setup', `${taskId}.json`), logPath: path.join(dataDir, 'logs', 'setup', `${taskId}.log`), signal };
      // Finished before. It may be on the wrong branch by now, which its worker is told to put right.
      if (await setup.isReady(dir, run)) return dir;
      signal.throwIfAborted();

      await git.addWorktree(project.rootPath, dir, branch, base);
      signal.throwIfAborted();
      if (project.copyFiles.length > 0) await git.copyIgnored(project.rootPath, dir, project.copyFiles);
      signal.throwIfAborted();
      await setup.run(dir, run);
      return dir;
    },
    commit: async (project, { worktree, branch }, message) => {
      if (worktree === null || branch === null) return null;
      const problem = await commitFolder(git, worktree, branch, message);
      // The agent may have made commits itself, so it is the branch that counts and not our own commit.
      return { headSha: await git.head(project.rootPath, branch), problem };
    },
  };
};
