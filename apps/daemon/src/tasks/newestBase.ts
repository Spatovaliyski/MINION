import { existsSync } from 'node:fs';
import { OrcError, type Id, type ProjectRecord, type Sha, type TaskRecord } from '@orc/contracts';
import { commitSubject, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { need } from '../emit.ts';
import { describeError } from '../log.ts';
import { findAuthors, type FoundConflict } from './conflicts.ts';

/** `merged`: where the branch stands now. `conflict`: the merge is open in the folder of the task, for its worker. */
export type Brought = { kind: 'merged'; sha: Sha; baseSha: Sha } | { kind: 'conflict'; conflict: FoundConflict };

/**
 * Brings the newest base branch into the folder of a task before anything is spent on old files: a turn, its checks and its review.
 * Only saves work. Whenever it can't, the merge at the end does the same, so nothing here keeps a task.
 * Nobody may work in the folder meanwhile.
 */
export const createNewestBase = ({ store, clock, log }: Core, git: Git) => {
  const mark = (taskId: Id, bringing: Sha | null): void => void store.tx(w => w.updateTask(taskId, { bringing }, clock()));

  /** Half a merge of an app that was stopped would look like work. Whoever commits or starts an agent there does this first. */
  const undo = async ({ id, worktree, bringing }: TaskRecord): Promise<void> => {
    if (bringing === null) return;
    try {
      if (worktree !== null && existsSync(worktree)) await git.undoMerge(worktree, bringing);
    } catch (error) {
      // A link leads out of the folder. The merge looks for one before it starts, so there is nothing to undo.
      if (!(error instanceof OrcError) || error.code !== 'rule_broken') throw error;
    }
    mark(id, null);
  };

  /**
   * Null when there is nothing to bring in, or it has to wait for the merge. Whoever calls it stores the result together with
   * `bringing: null`. Until then a restart undoes it and does it again.
   */
  const bring = async (project: ProjectRecord, taskId: Id): Promise<Brought | null> => {
    const task = need(store.read.task(taskId), 'task');
    const { worktree, branch, baseSha, machineId, title, conflict: earlier } = task;
    const { rootPath, baseBranch } = project;
    // Another computer has its folder. The merge here takes care of it.
    if (task.kind === 'report' || machineId !== null || worktree === null || branch === null || !existsSync(worktree)) return null;
    try {
      await undo(task);
      // Its worker resolves it. To commit it now would record the markers as the result.
      if (await git.isMerging(worktree)) return null;
      const latest = await git.head(rootPath, baseBranch);
      if (await git.isAncestor(rootPath, latest, await git.head(rootPath, branch))) return null;
      // The owner has taken commits back. Whether that is meant is asked before the merge.
      if (baseSha !== null && !(await git.isAncestor(rootPath, baseSha, latest))) return null;
      // Also refuses another branch.
      await git.commitAll(worktree, `${commitSubject(taskId, title)}\n\nFound in the folder before ${baseBranch} came in.\n\nTask: ${taskId}\n`, branch);
      const headSha = await git.head(rootPath, branch);
      mark(taskId, latest);
      const result = await git.mergeBaseInto(worktree, latest, { keepConflicts: true });
      if (result.ok) return { kind: 'merged', sha: result.sha, baseSha: latest };
      const { conflicts: files } = result;
      const authors = await findAuthors(store.read, git, project, { had: baseSha, latest }, files);
      // What was reviewed before an earlier conflict is still the last that anybody has seen.
      const seen = earlier?.isReviewed ? { headSha: earlier.headSha, isReviewed: true } : { headSha, isReviewed: false };
      return { kind: 'conflict', conflict: { ...seen, baseSha: latest, files, with: authors } };
    } catch (error) {
      if (!(error instanceof OrcError)) throw error;
      // Refused before the merge began, so what is uncommitted there is somebody's work and no leftover.
      if (error.code === 'conflict' || error.code === 'rule_broken') mark(taskId, null);
      else await undo(need(store.read.task(taskId), 'task'));
      log('info', 'The newest base branch could not be brought in, so the merge has to', { taskId, ...describeError(error) });
      return null;
    }
  };

  return { bring, undo };
};
