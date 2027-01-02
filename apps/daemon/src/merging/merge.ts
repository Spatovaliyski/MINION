import { existsSync } from 'node:fs';
import path from 'node:path';
import { canMerge } from '@orc/core';
import { OrcError, type GateRunRecord, type Id, type Ms, type ProjectConfig, type ProjectRecord, type Sha, type TaskPatch, type TaskRecord, type Writer } from '@orc/contracts';
import { commitSubject, worktreeDir } from '@orc/git';
import { isDecidedHere, need, needProject } from '../emit.ts';
import { afterMerge } from '../pushing/pushing.ts';
import { openHold } from '../tasks/holds.ts';
import { findAuthors } from '../tasks/conflicts.ts';
import { emitTask, isOver, isReviewedByOwner, step, tellEnded } from '../tasks/steps.ts';
import { patiently, type Verdict } from './checkRun.ts';
import type { CheckoutWatch } from './checkoutWatch.ts';
import type { Folders } from './folders.ts';
import { mayPass } from './setbacks.ts';
import { named, titled } from './texts.ts';
import { BROKEN_CONFIG, reasonOf, type VerifyParts } from './verify.ts';

/** Each one costs a complete run of the gates. */
export const MAX_MOVES = 3;
/** More commits than any task has. */
const ALL = 100_000;

/** `again`: something has moved, so it starts over. `over`: nothing more to do now, for whatever reason. */
type Progress = 'recorded' | 'again' | 'over';

const NO_STACK = { stackSha: null, stackBaseSha: null, stackTopSha: null } as const;

/** Merge `sha` with the commit `base` below it. */
const resultOf = ({ stackSha, stackBaseSha, mergeSha, mergeBaseSha }: TaskRecord): { base: Sha; sha: Sha } =>
  stackSha === null ? { base: mergeBaseSha as Sha, sha: mergeSha as Sha } : { base: stackBaseSha as Sha, sha: stackSha };

/** Whether one of them is the other, or lies in it. Git names a folder when all of it is in the way. */
const overlaps = (a: string, b: string): boolean => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

export type Merge = ReturnType<typeof createMerge>;

export interface MergeParts extends VerifyParts {
  folders: Folders;
  watch: CheckoutWatch;
  /** Aborts when the app closes. The last step listens to nothing else. */
  closing: AbortSignal;
}

/**
 * The steps that bring approved tasks into the base branch, and `one`, which goes all the way with a single
 * task. Each result is stored before the next step begins, so after a crash the same function goes on from
 * what is stored.
 */
export const createMerge = (parts: MergeParts) => {
  const { core, git, readBase, readFlags, check, outcomes, review, setbacks, folders, watch, closing } = parts;
  const { store, clock, newId, dataDir, log } = core;
  /** Checks of a stack that did not pass, so that a task which is left alone with one isn't checked twice. */
  const failed = new Map<Sha, { projectId: Id; verdict: Verdict }>();

  /** Null when the task was cancelled, its merge has ended in another way, or another computer decides about its project. */
  const inMerge = (w: Writer, taskId: Id): TaskRecord | null => {
    const task = need(w.task(taskId), 'task');
    return task.state === 'merging' && isDecidedHere(w, task.projectId) ? task : null;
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

  /** The task stays in the queue and says what the owner has to do. */
  const block = (w: Writer, { id: taskId, projectId }: TaskRecord, reason: string, at: Ms): void => {
    step(w, taskId, { t: 'base_blocked' }, at);
    openHold(w, { id: newId(), projectId, taskId, questionId: null, kind: 'base_blocked', createdBy: 'system', reason, expiresAt: null, createdAt: at });
  };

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

  /** Keeps what turned up in the folder after the submission, on the branch. Null when there was nothing. */
  const commitLeft = ({ id: taskId, title, branch }: TaskRecord, dir: string, signal: AbortSignal): Promise<Sha | null> =>
    patiently(signal, () => git.commitAll(dir, `${commitSubject(taskId, title)}\n\nFound in the folder after the submission.\n\nTask: ${taskId}\n`, branch as string));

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
    const { id: taskId } = task;
    const branch = task.branch as string;
    const before = task.mergeSha ?? (task.headSha as Sha);
    const dir = await place(task, project);
    try {
      if (resumed) await patiently(signal, () => git.undoMerge(dir, base));
      const left = await commitLeft(task, dir, signal);
      if (left !== null || (!resumed && (await git.head(rootPath, branch)) !== before)) return await changed(task, project);
      if (!save(taskId, { mergeBaseSha: base })) return 'over';

      // Made and checked in a stack that stood on this very commit. Another merge would have to be checked again.
      const made = task.stackBaseSha === base ? task.stackSha : null;
      const result = await patiently(signal, () => git.mergeBaseInto(dir, made ?? base, { keepConflicts: true }));
      if (!result.ok) {
        const { conflicts: files } = result;
        const authors = await findAuthors(store.read, git, project, { had: task.baseSha, latest: base }, files);
        // Nobody has looked at it where passing checks were enough.
        const isReviewed = task.mergeYes?.by !== 'nobody';
        settle(taskId, (w, now, at) => outcomes.conflict(w, now, baseBranch, { headSha: before, baseSha: base, files, with: authors, isReviewed }, at));
        // Cancelled at this very moment: no worker will ever resolve it.
        if (isOver(need(store.read.task(taskId), 'task'))) await git.undoMerge(dir, base);
        return 'over';
      }
      if (!(await isOnlyMerge(rootPath, base, before, result.sha))) return await changed(task, project);
      return save(taskId, { mergeSha: result.sha, ...(result.sha === task.stackSha ? {} : NO_STACK) }) ? result.sha : 'over';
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

  /** What has to be settled before anything is merged, and where the merge begins. `resumed`: see `mergeBase`. */
  const examine = async (task: TaskRecord, project: ProjectRecord, latest: Sha, signal: AbortSignal): Promise<'over' | { base: Sha; isMerged: boolean; resumed: boolean }> => {
    const { rootPath } = project;
    const { id: taskId, headSha: submitted, mergeBaseSha: stored } = task;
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
    return { base, isMerged, resumed };
  };

  const canLand = (w: Writer, task: TaskRecord, config: ProjectConfig, checked: { sha: Sha; runs: readonly GateRunRecord[] }): ReturnType<typeof canMerge> => {
    const headSha = task.headSha as Sha;
    const { mergePolicy: policy, freshReview } = needProject(w, task.projectId);
    return canMerge({
      state: task.state,
      policy,
      freshReview,
      isReviewed: review.fresh.isGood(w, task.id, headSha),
      flags: task.flags,
      isOwners: isReviewedByOwner(w, task),
      makers: task.makers,
      config,
      headSha,
      mergeSha: checked.sha,
      ownerApprovedSha: w.mergeApproval(task.id, headSha) ? headSha : null,
      runs: checked.runs,
    });
  };

  /** Everything up to the point from which there is no way back. */
  const prepare = async (task: TaskRecord, project: ProjectRecord, signal: AbortSignal): Promise<Progress> => {
    const { rootPath, baseBranch } = project;
    const { id: taskId } = task;
    const latest = await git.head(rootPath, baseBranch);
    const start = await examine(task, project, latest, signal);
    if (start === 'over') return 'over';
    const { base, isMerged, resumed } = start;
    let mergeSha = task.mergeSha as Sha;
    if (!isMerged || task.mergeBaseSha !== latest) {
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
    const known = failed.get(mergeSha)?.verdict;
    failed.delete(mergeSha);
    const verdict = known ?? (await check({ project, taskId, priority: task.priority, phase: 'merge', sha: mergeSha, base, config }, signal));
    // The last check never waits for another computer.
    if (verdict.kind === 'aborted' || verdict.kind === 'waiting') return 'over';
    if (verdict.kind === 'unavailable') return settle(taskId, (w, now, at) => outcomes.unavailable(w, now, verdict.reason, at));
    if (verdict.kind === 'failed') return settle(taskId, (w, now, at) => outcomes.gatesFailed(w, now, { phase: 'merge', baseBranch, ...verdict }, at));
    if ((await git.head(rootPath, baseBranch)) !== base) return 'again';

    return store.tx((w): Progress => {
      const at = clock();
      const now = inMerge(w, taskId);
      // Stopped or held at this very moment, for example because the owner has begun to test.
      if (!now || signal.aborted || w.activeHolds({ taskId }, at).length > 0) return 'over';
      const result = canLand(w, now, config, { sha: mergeSha, runs: w.gateRuns({ taskId, sha: mergeSha }) });
      if (result.ok) {
        step(w, taskId, { t: 'merge_recorded' }, at, { patch: NO_STACK });
        return 'recorded';
      }
      if (result.blockers.some(({ code }) => code !== 'owner_approval')) return 'again';
      review.ask(w, now, now.headSha as Sha, at);
      return 'over';
    });
  };

  const merged = (w: Writer, task: TaskRecord, project: ProjectRecord, at: Ms): void => {
    const { id: taskId, projectId } = task;
    const { base, sha } = resultOf(task);
    step(w, taskId, { t: 'merged' }, at, { patch: { mergeSha: sha, mergeBaseSha: base, ...NO_STACK, lastError: null }, endSession: true });
    w.emit({ type: 'merge.finished', payload: { taskId, sha, baseSha: base }, projectId, at });
    afterMerge(w, newId, task);
    tellEnded(w, newId, { key: `merged:${taskId}`, task, body: `Task ${taskId} was merged into ${project.baseBranch} as commit ${sha}. ${titled(task)}` }, at);
  };

  /** Files in the owner's checkout keep only the tasks that change them. When that says nothing, all of them. */
  const inTheWay = async (tasks: readonly TaskRecord[], rootPath: string, files: readonly string[]): Promise<TaskRecord[]> => {
    if (tasks.length === 1) return [...tasks];
    const found: TaskRecord[] = [];
    for (const task of tasks) {
      const { base, sha } = resultOf(task);
      const changes = (await git.diff(rootPath, base, sha)).files.flatMap(({ path: name, oldPath }) => (oldPath === null ? [name] : [name, oldPath]));
      if (files.some(file => changes.some(name => overlaps(file, name)))) found.push(task);
    }
    return found.length > 0 ? found : [...tasks];
  };

  /**
   * Moves the base branch to the merge of the last of these tasks, which has the others below it. The merges
   * are recorded, so this is repeated until it is known how it ended. `again`: the base branch has moved.
   */
  const land = async (tasks: readonly TaskRecord[], project: ProjectRecord): Promise<Exclude<Progress, 'recorded'>> => {
    if (!isDecidedHere(store.read, project.id)) return 'over';
    const { rootPath, baseBranch } = project;
    const ids = tasks.map(({ id }) => id);
    const { base } = resultOf(tasks[0] as TaskRecord);
    const { sha } = resultOf(tasks.at(-1) as TaskRecord);
    const settleAll = (change: (w: Writer, task: TaskRecord, at: Ms) => void): 'over' => {
      store.tx(w => {
        const at = clock();
        for (const id of ids) {
          const task = inMerge(w, id);
          if (task) change(w, task, at);
        }
      });
      return 'over';
    };
    const finish = (): 'over' => {
      settleAll((w, now, at) => merged(w, now, project, at));
      for (const id of ids) {
        watch.forget(id);
        folders.removeFinished(id);
      }
      return 'over';
    };
    try {
      const result = await patiently(closing, () => git.fastForward(rootPath, baseBranch, base, sha));
      if (result.ok) {
        finish();
        await readBase(project.id, sha);
        return 'over';
      }
      if (result.why === 'base_moved') {
        settleAll((w, { id }, at) => void step(w, id, { t: 'base_moved' }, at));
        return 'again';
      }
      const { checkout } = result;
      // While the owner is in the middle of something, Git names every uncommitted file, whether it matters or not.
      const isUnfinished = await watch.isUnfinished(checkout, baseBranch);
      const files = isUnfinished ? [] : result.files;
      const what = files.length > 0 ? `Uncommitted files in ${checkout} are in the way: ${named(files)}` : `A rebase or merge is unfinished in ${checkout}`;
      const blocked = new Set((files.length > 0 ? await inTheWay(tasks, rootPath, files) : tasks).map(({ id }) => id));
      settleAll((w, now, at) => {
        if (!blocked.has(now.id)) return void step(w, now.id, { t: 'base_moved' }, at);
        block(w, now, `${what}. The merge goes on by itself once that is cleared up`, at);
        w.emit({ type: 'merge.blocked', payload: { taskId: now.id, files, checkout }, projectId: project.id, at });
      });
      for (const id of blocked) await watch.add(id, { files, checkout, branch: baseBranch });
      return 'over';
    } catch (error) {
      if (closing.aborted) return 'over';
      const reason = reasonOf(core, error, ids.join(', '));
      const hasLanded = await git
        .head(rootPath, baseBranch)
        .then(head => git.isAncestor(rootPath, sha, head))
        .catch(() => null);
      if (hasLanded) return finish();
      store.tx(w => {
        const at = clock();
        const left = ids.flatMap(id => inMerge(w, id) ?? []);
        if (left.length === 0) return;
        // Such as a branch that was renamed after it had moved. The merge stays recorded, because nothing may say that it didn't land.
        if (hasLanded === null) return setbacks.add(w, left, 'failed', `Nobody can tell whether this work has reached ${baseBranch}. ${reason}`, at, 'The next look');
        for (const { id } of left) step(w, id, { t: 'base_blocked' }, at);
        setbacks.add(w, left, 'failed', `${baseBranch} could not be moved. ${reason}`, at);
      });
      return 'over';
    }
  };

  /** Before anything was recorded: the owner decides, or it is tried again a little later. */
  const stopped = (taskId: Id, error: unknown): void => {
    const reason = reasonOf(core, error, taskId);
    settle(taskId, (w, now, at) => {
      if (!mayPass(error)) return outcomes.unavailable(w, now, `The merge can't go on. ${reason}`, at);
      setbacks.add(w, [now], 'failed', `The merge could not go on. ${reason}`, at);
    });
  };

  const keepsMoving = (taskIds: readonly Id[], { baseBranch }: ProjectRecord): void => {
    log('info', 'A merge waits, because the base branch keeps moving', { taskIds });
    store.tx(w => {
      const left = taskIds.flatMap(id => inMerge(w, id) ?? []);
      if (left.length > 0) setbacks.add(w, left, 'moved', `${baseBranch} has moved ${MAX_MOVES} times while this task was checked together with it`, clock());
    });
  };

  const one = async (taskId: Id, signal: AbortSignal): Promise<void> => {
    for (let moves = 0; ; ) {
      const task = need(store.read.task(taskId), 'task');
      const project = need(store.read.project(task.projectId), 'project');
      if (task.state !== 'merging' || project.archivedAt !== null || !isDecidedHere(store.read, project.id) || (signal.aborted && !task.mergeRecorded)) return;
      let progress: Progress;
      try {
        progress = task.mergeRecorded ? await land([task], project) : await prepare(task, project, signal);
      } catch (error) {
        if (task.mergeRecorded) throw error;
        if (!signal.aborted) stopped(taskId, error);
        return;
      }
      if (progress === 'over') return;
      if (progress === 'recorded') continue;
      if (++moves < MAX_MOVES) continue;
      return keepsMoving([taskId], project);
    }
  };

  /** Its branch with all of the base branch in it, as `one` makes it. Null when the task can't go on now, which is settled then. */
  const onBase = async (taskId: Id, project: ProjectRecord, latest: Sha, signal: AbortSignal): Promise<Sha | null> => {
    const task = need(store.read.task(taskId), 'task');
    const start = await examine(task, project, latest, signal);
    if (start === 'over') return null;
    if (start.isMerged && task.mergeBaseSha === latest) return task.mergeSha;
    const result = await mergeBase(task, project, start.base, start.resumed, signal);
    if (result === 'over' || result === 'again') return null;
    return start.base === latest ? result : onBase(taskId, project, latest, signal);
  };

  /** The end of its branch, with nothing on it or in its folder that nobody knows. Null as with `onBase`. */
  const tipOf = async (taskId: Id, project: ProjectRecord, latest: Sha, signal: AbortSignal): Promise<Sha | null> => {
    const task = need(store.read.task(taskId), 'task');
    const start = await examine(task, project, latest, signal);
    if (start === 'over') return null;
    if (start.resumed) {
      const result = await mergeBase(task, project, start.base, true, signal);
      return result === 'over' || result === 'again' ? null : result;
    }
    const tip = task.mergeSha ?? (task.headSha as Sha);
    const { worktree } = task;
    const branch = task.branch as string;
    try {
      if ((worktree !== null && existsSync(worktree) && (await commitLeft(task, worktree, signal)) !== null) || (await git.head(project.rootPath, branch)) !== tip) {
        await changed(task, project);
        return null;
      }
    } catch (error) {
      if (!(error instanceof OrcError) || error.code !== 'rule_broken') throw error;
      settle(taskId, (w, now, at) => outcomes.sendBack(w, now, error.message, at));
      return null;
    }
    return tip;
  };

  /** Judges what this task alone adds. False when the owner has to agree first, and then they are asked. */
  const isAllowed = async (taskId: Id, project: ProjectRecord, config: ProjectConfig, from: Sha, to: Sha): Promise<boolean> => {
    // What lies below in the stack was approved, and decides which files the gates run, as if it had landed already.
    const flags = await readFlags({ rootPath: project.rootPath, from, to, base: from, config });
    return store.tx(w => {
      const task = inMerge(w, taskId);
      if (!task) return false;
      const at = clock();
      if (JSON.stringify(flags) !== JSON.stringify(task.flags)) {
        w.updateTask(taskId, { flags }, at);
        emitTask(w, taskId, at);
      }
      const result = canLand(w, { ...task, flags }, config, { sha: to, runs: [] });
      if (result.ok || !result.blockers.some(({ code }) => code === 'owner_approval')) return true;
      review.ask(w, task, task.headSha as Sha, at);
      return false;
    });
  };

  return { one, land, onBase, tipOf, isAllowed, canLand, stopped, keepsMoving, failed };
};
