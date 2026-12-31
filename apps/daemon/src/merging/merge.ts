import { existsSync } from 'node:fs';
import path from 'node:path';
import { canMerge, clockTime } from '@orc/core';
import { OrcError, type Id, type Ms, type ProjectRecord, type Sha, type TaskPatch, type TaskRecord, type Writer } from '@orc/contracts';
import { commitSubject, worktreeDir } from '@orc/git';
import { need, needProject } from '../emit.ts';
import { afterMerge } from '../pushing/pushing.ts';
import { openHold } from '../tasks/holds.ts';
import { emitTask, isOver, isReviewedByOwner, step, tellEnded } from '../tasks/steps.ts';
import { isBusy, patiently } from './checkRun.ts';
import type { CheckoutWatch } from './checkoutWatch.ts';
import type { Folders } from './folders.ts';
import { named, titled } from './texts.ts';
import { BROKEN_CONFIG, reasonOf, type VerifyParts } from './verify.ts';

/** Each one costs a complete run of the gates. */
const MAX_MOVES = 3;
/** By then, whoever keeps moving the base branch may have finished. */
const MOVES_PAUSE_MS: Ms = 10 * 60_000;
/** For a program that holds a file open. */
const BUSY_PAUSE_MS: Ms = 2 * 60_000;
/** More commits than any task has. */
const ALL = 100_000;

/** `again`: something has moved, so it starts over. `over`: nothing more to do now, for whatever reason. */
type Progress = 'recorded' | 'again' | 'over';

export interface MergeParts extends VerifyParts {
  folders: Folders;
  watch: CheckoutWatch;
  /** Aborts when the app closes. The last step listens to nothing else. */
  closing: AbortSignal;
}

/**
 * Brings one approved task into the base branch. Each result is stored before the next step begins,
 * so after a crash the same function goes on from what is stored.
 */
export const createMerge = (parts: MergeParts) => {
  const { core, git, readBase, readFlags, check, outcomes, review, folders, watch, closing } = parts;
  const { store, clock, newId, dataDir, log } = core;

  /** Null when the task was cancelled or its merge has ended in another way. */
  const inMerge = (w: Writer, taskId: Id): TaskRecord | null => {
    const task = need(w.task(taskId), 'task');
    return task.state === 'merging' ? task : null;
  };
  /** Does nothing for a task that is no longer being merged. */
  const settle = (taskId: Id, change: (w: Writer, task: TaskRecord, at: Ms) => void): 'over' => {
    store.tx(w => {
      const task = inMerge(w, taskId);
      if (task) change(w, task, clock());
    });
    return 'over';
  };
  const save = (taskId: Id, patch: TaskPatch): boolean =>
    store.tx(w => {
      if (!inMerge(w, taskId)) return false;
      const at = clock();
      w.updateTask(taskId, patch, at);
      emitTask(w, taskId, at);
      return true;
    });

  /** The task stays in the queue and says why it waits. Without `until`, the owner has to do something. */
  const block = (w: Writer, task: TaskRecord, reason: string, until: Ms | null, at: Ms): void => {
    step(w, task.id, { t: 'base_blocked' }, at);
    wait(w, task, reason, until, at);
  };
  const wait = (w: Writer, { id: taskId, projectId }: TaskRecord, reason: string, until: Ms | null, at: Ms): void =>
    openHold(w, { id: newId(), projectId, taskId, questionId: null, kind: 'base_blocked', createdBy: 'system', reason, expiresAt: until, createdAt: at });

  /** Other commits on the branch than the one that was approved and those the app made itself. */
  const changed = async (task: TaskRecord, project: ProjectRecord): Promise<'over'> => {
    const headSha = await git.head(project.rootPath, task.branch as string);
    return settle(task.id, (w, now, at) => {
      review.expire(w, task.id, at);
      const reason = `The branch has changed since commit ${task.headSha} was submitted, so neither its checks nor its approval count any more`;
      outcomes.sendBack(w, now, reason, at, { headSha });
    });
  };

  /** The folder may have been given back while the task waited for its review. */
  const place = async (task: TaskRecord, project: ProjectRecord): Promise<string> => {
    const dir = task.worktree ?? worktreeDir(store.read.settings().machine.worktreesDir ?? path.join(dataDir, 'worktrees'), task.id);
    if (task.worktree === null) save(task.id, { worktree: dir });
    if (!existsSync(dir)) await git.addWorktree(project.rootPath, dir, task.branch as string, task.headSha as Sha);
    return dir;
  };

  /** Only the merge itself may have been added to what was there: nobody has looked at anything else. */
  const isOnlyMerge = async (rootPath: string, base: Sha, before: Sha, after: Sha): Promise<boolean> => {
    if (after === before) return true;
    // Without commits of its own, it only follows the base branch. There is no merge commit then.
    if (await git.isAncestor(rootPath, before, base)) return after === base;
    if (await git.isAncestor(rootPath, base, before)) return false;
    if (!(await git.isAncestor(rootPath, before, after))) return false;
    const known = new Set((await git.log(rootPath, base, before, ALL)).map(({ sha }) => sha));
    return (await git.log(rootPath, base, after, ALL)).every(({ sha }) => sha === after || known.has(sha));
  };

  /**
   * Merges `base` into the task's branch. `over` when that ended the merge for now, `again` when its
   * folder went away. `resumed`: the app was stopped after `base` had been stored, and nobody knows how
   * far Git came.
   */
  const mergeBase = async (task: TaskRecord, project: ProjectRecord, base: Sha, resumed: boolean, signal: AbortSignal): Promise<Sha | 'over' | 'again'> => {
    const { rootPath, baseBranch } = project;
    const { id: taskId, title } = task;
    const branch = task.branch as string;
    const before = task.mergeSha ?? (task.headSha as Sha);
    const dir = await place(task, project);
    try {
      if (resumed) await patiently(signal, () => git.undoMerge(dir, base));
      const left = await patiently(signal, () => git.commitAll(dir, `${commitSubject(taskId, title)}\n\nFound in the folder after the submission.\n\nTask: ${taskId}\n`, branch));
      if (left !== null || (!resumed && (await git.head(rootPath, branch)) !== before)) return await changed(task, project);
      if (!save(taskId, { mergeBaseSha: base })) return 'over';

      const result = await patiently(signal, () => git.mergeBaseInto(dir, base, { keepConflicts: true }));
      if (!result.ok) {
        const { conflicts: files } = result;
        settle(taskId, (w, now, at) => outcomes.conflict(w, now, { baseBranch, files }, at));
        // Cancelled at this very moment: no worker will ever resolve it.
        if (isOver(need(store.read.task(taskId), 'task'))) await git.undoMerge(dir, base);
        return 'over';
      }
      if (!(await isOnlyMerge(rootPath, base, before, result.sha))) return await changed(task, project);
      return save(taskId, { mergeSha: result.sha }) ? result.sha : 'over';
    } catch (error) {
      if (!(error instanceof OrcError) || signal.aborted) throw error;
      // Git has put the folder back. What anybody changes in it from now on is no leftover of this merge.
      save(taskId, { mergeBaseSha: task.mergeBaseSha });
      // The owner had it removed while the task waited for its approval. The next round makes a new one.
      if (!existsSync(dir)) return 'again';
      // Something has written to the folder in between. The next try finds it and says so to the worker.
      if (error.code === 'conflict') throw new OrcError('busy', error.message);
      if (error.code === 'rule_broken') return settle(taskId, (w, now, at) => outcomes.sendBack(w, now, error.message, at));
      throw error;
    }
  };

  /**
   * The owner has taken commits back out of the base branch that this work was made on top of.
   * Merging it would bring them in again, and nobody would notice. Null when that isn't so.
   */
  const takenBack = async ({ rootPath, baseBranch }: ProjectRecord, had: Sha, latest: Sha): Promise<string | null> => {
    if (had === latest || (await git.isAncestor(rootPath, had, latest))) return null;
    const commits = (await git.missingFrom(rootPath, latest, had)).map(({ sha, subject }) => `${sha.slice(0, 8)} "${subject}"`);
    if (commits.length === 0) return null;
    return `${baseBranch} no longer contains commits that this work was made on top of: ${named(commits)}. Merging it would bring them back. If that is fine, let the task go on and it is merged after its next submission. Otherwise tell its worker to undo them`;
  };

  /**
   * The base branch had all of it before this merge began: the owner merged it by hand, or an earlier
   * version of the app took a commit of the base branch for the result. Merging that would only claim
   * that something had been done.
   */
  const nothingToMerge = async (task: TaskRecord, project: ProjectRecord, resumed: boolean, signal: AbortSignal): Promise<'over'> => {
    const { rootPath, baseBranch } = project;
    const { mergeBaseSha, worktree } = task;
    // Half a merge would look like the work of the next turn. After a whole one, what is in the folder is somebody's work.
    if (resumed && mergeBaseSha !== null && worktree !== null && existsSync(worktree)) await patiently(signal, () => git.undoMerge(worktree, mergeBaseSha));
    const headSha = await git.head(rootPath, task.branch as string);
    if (headSha !== task.baseSha && !(await git.isAncestor(rootPath, headSha, await git.head(rootPath, baseBranch)))) return changed(task, project);
    return settle(task.id, (w, now, at) => outcomes.nothingToMerge(w, now, baseBranch, at, { headSha: null, baseSha: headSha, mergeSha: null, mergeBaseSha: null }));
  };

  /** Everything up to the point from which there is no way back. */
  const prepare = async (task: TaskRecord, project: ProjectRecord, signal: AbortSignal): Promise<Progress> => {
    const { rootPath, baseBranch } = project;
    const { id: taskId, headSha: submitted, mergeBaseSha: stored } = task;
    const latest = await git.head(rootPath, baseBranch);
    const isMerged = stored !== null && task.mergeSha !== null && (await git.isAncestor(rootPath, stored, task.mergeSha));
    const resumed = stored !== null && !isMerged;
    // Asked of the base that this merge began with. Work that the owner merges by hand while it waits does get there.
    if (submitted === null || submitted === task.baseSha || (await git.isAncestor(rootPath, submitted, stored ?? latest))) return nothingToMerge(task, project, resumed, signal);
    const base = resumed ? stored : latest;
    const had = stored ?? task.baseSha;
    // Asked once. An interrupted merge has to be put right first.
    const askedKey = `taken-back:${taskId}:${had}`;
    if (!resumed && had !== null && store.read.messageByKey(askedKey) === null) {
      const reason = await takenBack(project, had, latest);
      if (reason !== null) return settle(taskId, (w, now, at) => outcomes.unavailable(w, now, reason, at, {}, askedKey));
    }
    let mergeSha = task.mergeSha as Sha;
    if (!isMerged || stored !== latest) {
      const result = await mergeBase(task, project, base, resumed, signal);
      if (result === 'over' || result === 'again') return result;
      mergeSha = result;
    }
    if (base !== latest) return 'again';
    if (signal.aborted) return 'over';

    const { config, error } = await readBase(project.id, base);
    if (!config) return settle(taskId, (w, now, at) => outcomes.unavailable(w, now, `${BROKEN_CONFIG}. ${error}`, at));
    // Of all that would reach the base branch, judged by the rules that are there now.
    const flags = await readFlags({ rootPath, from: base, to: mergeSha, base, config });
    if (JSON.stringify(flags) !== JSON.stringify(task.flags)) save(taskId, { flags });
    const verdict = await check({ project, taskId, priority: task.priority, phase: 'merge', sha: mergeSha, base, config }, signal);
    if (verdict.kind === 'aborted') return 'over';
    if (verdict.kind === 'unavailable') return settle(taskId, (w, now, at) => outcomes.unavailable(w, now, verdict.reason, at));
    if (verdict.kind === 'failed') return settle(taskId, (w, now, at) => outcomes.gatesFailed(w, now, { phase: 'merge', baseBranch, ...verdict }, at));
    if ((await git.head(rootPath, baseBranch)) !== base) return 'again';

    return store.tx((w): Progress => {
      const at = clock();
      const now = inMerge(w, taskId);
      // Stopped or held at this very moment, for example because the owner has begun to test.
      if (!now || signal.aborted || w.activeHolds({ taskId }, at).length > 0) return 'over';
      const headSha = now.headSha as Sha;
      const result = canMerge({
        state: now.state,
        policy: needProject(w, now.projectId).mergePolicy,
        flags: now.flags,
        isOwners: isReviewedByOwner(w, now),
        config,
        headSha,
        mergeSha,
        ownerApprovedSha: w.mergeApproval(taskId, headSha) ? headSha : null,
        runs: w.gateRuns({ taskId, sha: mergeSha }),
      });
      if (result.ok) {
        step(w, taskId, { t: 'merge_recorded' }, at);
        return 'recorded';
      }
      if (result.blockers.some(({ code }) => code !== 'owner_approval')) return 'again';
      review.ask(w, now, headSha, at);
      return 'over';
    });
  };

  const merged = (w: Writer, task: TaskRecord, project: ProjectRecord, at: Ms): void => {
    const { id: taskId, projectId } = task;
    const sha = task.mergeSha as Sha;
    step(w, taskId, { t: 'merged' }, at, { patch: { lastError: null }, endSession: true });
    w.emit({ type: 'merge.finished', payload: { taskId, sha, baseSha: task.mergeBaseSha as Sha }, projectId, at });
    afterMerge(w, newId, task);
    tellEnded(w, newId, { key: `merged:${taskId}`, task, body: `Task ${taskId} was merged into ${project.baseBranch} as commit ${sha}. ${titled(task)}` }, at);
  };

  /** Moves the base branch. The merge is recorded, so this is repeated until it is known how it ended. */
  const land = async (task: TaskRecord, project: ProjectRecord): Promise<Exclude<Progress, 'recorded'>> => {
    const { rootPath, baseBranch } = project;
    const { id: taskId } = task;
    const base = task.mergeBaseSha as Sha;
    const mergeSha = task.mergeSha as Sha;
    try {
      const result = await patiently(closing, () => git.fastForward(rootPath, baseBranch, base, mergeSha));
      if (result.ok) {
        settle(taskId, (w, now, at) => merged(w, now, project, at));
        watch.forget(taskId);
        folders.removeFinished(taskId);
        await readBase(project.id, mergeSha);
        return 'over';
      }
      if (result.why === 'base_moved') {
        settle(taskId, (w, _, at) => void step(w, taskId, { t: 'base_moved' }, at));
        return 'again';
      }
      const { checkout } = result;
      // While the owner is in the middle of something, Git names every uncommitted file, whether it matters or not.
      const isUnfinished = await watch.isUnfinished(checkout, baseBranch);
      const files = isUnfinished ? [] : result.files;
      const what = files.length > 0 ? `Uncommitted files in ${checkout} are in the way: ${named(files)}` : `A rebase or merge is unfinished in ${checkout}`;
      settle(taskId, (w, now, at) => {
        block(w, now, `${what}. The merge goes on by itself once that is cleared up`, null, at);
        w.emit({ type: 'merge.blocked', payload: { taskId, files, checkout }, projectId: project.id, at });
      });
      await watch.add(taskId, { files, checkout, branch: baseBranch });
      return 'over';
    } catch (error) {
      if (closing.aborted) return 'over';
      const reason = reasonOf(core, error, taskId);
      const hasLanded = await git
        .head(rootPath, baseBranch)
        .then(head => git.isAncestor(rootPath, mergeSha, head))
        .catch(() => null);
      if (hasLanded) {
        settle(taskId, (w, now, at) => merged(w, now, project, at));
        folders.removeFinished(taskId);
        return 'over';
      }
      return settle(taskId, (w, now, at) => {
        const until = at + (isBusy(error) ? BUSY_PAUSE_MS : MOVES_PAUSE_MS);
        // Such as a branch that was renamed after it had moved. The merge stays recorded, because nothing may say that it didn't land.
        if (hasLanded === null) wait(w, now, `Nobody can tell whether this work has reached ${baseBranch}. ${reason}. The next look is at ${clockTime(until, at)}`, until, at);
        else block(w, now, `${baseBranch} could not be moved. ${reason}. The next try is at ${clockTime(until, at)}`, until, at);
      });
    }
  };

  return async (taskId: Id, signal: AbortSignal): Promise<void> => {
    for (let moves = 0; ; ) {
      const task = need(store.read.task(taskId), 'task');
      const project = need(store.read.project(task.projectId), 'project');
      if (task.state !== 'merging' || project.archivedAt !== null || (signal.aborted && !task.mergeRecorded)) return;
      let progress: Progress;
      try {
        progress = task.mergeRecorded ? await land(task, project) : await prepare(task, project, signal);
      } catch (error) {
        if (task.mergeRecorded) throw error;
        if (signal.aborted) return;
        const reason = reasonOf(core, error, taskId);
        settle(taskId, (w, now, at) => {
          if (!isBusy(error)) return outcomes.unavailable(w, now, `The merge can't go on. ${reason}`, at);
          const until = at + BUSY_PAUSE_MS;
          block(w, now, `${reason}. The next try is at ${clockTime(until, at)}`, until, at);
        });
        return;
      }
      if (progress === 'over') return;
      if (progress === 'recorded') continue;
      if (++moves < MAX_MOVES) continue;
      log('info', 'A merge waits, because the base branch keeps moving', { taskId });
      settle(taskId, (w, now, at) => {
        const until = at + MOVES_PAUSE_MS;
        block(w, now, `${project.baseBranch} has moved ${moves} times while this task was checked together with it. The next try is at ${clockTime(until, at)}`, until, at);
      });
      return;
    }
  };
};

