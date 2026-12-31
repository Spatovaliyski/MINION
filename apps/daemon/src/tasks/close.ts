import { existsSync } from 'node:fs';
import path from 'node:path';
import { OrcError, type Id, type Ms, type TaskEvent, type TaskRecord, type Writer } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { need, needProject } from '../emit.ts';
import type { Review } from '../merging/review.ts';
import { named, titled } from '../merging/texts.ts';
import type { Questions } from './questions.ts';
import { requireNewest } from './reports.ts';
import { needTask, step, tellEnded, wakesLead } from './steps.ts';

/** What was found in the folder and on the branch of a task. */
export interface Look {
  /** Of the submission that was looked at. A later one needs a new look. */
  turnId: Id | null;
  /** Why the task can't be closed. Null when all is as it was submitted. */
  problem: OrcError | null;
}

export interface Closing {
  /** Git takes a moment, so this comes before the transaction. Throws only for a task that doesn't exist. */
  look(id: Id): Promise<Look>;
  /** Accepts the result of a task in review that has no commit. */
  close(w: Writer, id: Id, by: 'owner' | 'lead', look: Look, at: Ms): void;
  /**
   * Accepts exactly this report, which ends its task. The merge policy says nothing about it, because
   * nothing reaches the project.
   */
  accept(w: Writer, id: Id, reportId: Id, by: 'owner' | 'lead', at: Ms): void;
}

const changed = (what: string): OrcError =>
  new OrcError('conflict', `${what}. Closing the task would leave that behind, so it stays in review. Request changes, so that its worker looks at it and submits again`);

export const createClosing = ({ store, newId }: Pick<Core, 'store' | 'newId'>, git: Pick<Git, 'head' | 'status'>, review: Review, questions: Questions): Closing => {
  const inspect = async ({ projectId, branch, baseSha, worktree }: TaskRecord): Promise<void> => {
    const { rootPath } = needProject(store.read, projectId);
    if (branch !== null && (await git.head(rootPath, branch)) !== baseSha) throw changed(`The branch ${branch} has commits that were not there when the task was submitted`);
    if (worktree === null) return;
    if (!existsSync(worktree)) {
      if (existsSync(path.dirname(worktree))) return;
      throw new OrcError('conflict', `The folder of this task can't be reached: ${worktree}. Connect its drive, then try again`);
    }
    const { dirty } = await git.status(worktree);
    if (dirty.length > 0) throw changed(`Files in the folder of this task have changed since it was submitted: ${named(dirty)}`);
    // Commits on another branch or on none, which the branch of the task doesn't show.
    if ((await git.head(worktree)) !== baseSha) throw changed('The folder of this task has other commits than its branch');
  };

  /** The end of a task without a merge. `told`: what the Manager hears when the owner decided. */
  const end = (w: Writer, task: TaskRecord, event: Extract<TaskEvent, { t: 'closed' | 'report_accepted' }>, reason: string, told: string, at: Ms): void => {
    const { id } = task;
    const effects = step(w, id, event, at, { patch: { lastError: null, mayPush: false }, endSession: true });
    review.expire(w, id, at);
    questions.close(w, id, reason, at);
    if (wakesLead(effects)) tellEnded(w, newId, { key: `closed:${id}`, task, body: `${told} ${titled(task)}` }, at);
  };

  return {
    look: async id => {
      const task = needTask(store.read, id);
      const problem = await inspect(task).then(
        () => null,
        (error: unknown) => {
          if (error instanceof OrcError) return error;
          throw error;
        },
      );
      return { turnId: task.submission?.turnId ?? null, problem };
    },
    close: (w, id, by, look, at) => {
      const task = needTask(w, id);
      if (task.kind === 'report') throw new OrcError('rule_broken', 'This task ends in a report. Read that and accept it instead (accept_report)');
      if (task.state !== 'review') throw new OrcError('illegal_transition', 'Only a task in review can be closed');
      if (task.headSha !== null) throw new OrcError('rule_broken', 'This task has a commit, and closing it would leave that behind. Approve its merge, request changes or cancel it');
      if (review.discarding.has(id)) throw new OrcError('busy', 'The folder of this task is being given back. Try again in a moment');
      if ((task.submission?.turnId ?? null) !== look.turnId) throw new OrcError('stale', 'There is a newer result than the one you looked at. Read it first');
      if (look.problem) throw look.problem;
      end(w, task, { t: 'closed', by }, 'The task was closed', `The owner accepted the result of task ${id} and closed it. It changed nothing, so nothing was merged.`, at);
    },
    accept: (w, id, reportId, by, at) => {
      const task = needTask(w, id);
      if (task.kind !== 'report') throw new OrcError('rule_broken', 'This task ends in changes, not in a report');
      if (task.state !== 'review') throw new OrcError('illegal_transition', 'Only a report in review can be accepted');
      requireNewest(task, reportId);
      end(w, task, { t: 'report_accepted', by }, 'The report was accepted', `The owner accepted the report of task ${id}.`, at);
    },
  };
};
