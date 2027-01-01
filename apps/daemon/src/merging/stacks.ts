import { gateEvidence, stackOn, stackPart, wholeStack } from '@orc/core';
import { CONFIG_FILE, type Id, type ProjectConfig, type ProjectRecord, type Sha, type TaskRecord } from '@orc/contracts';
import { isDecidedHere, need } from '../emit.ts';
import { describeError } from '../log.ts';
import { emitTask, step } from '../tasks/steps.ts';
import { MAX_MOVES, type Merge, type MergeParts } from './merge.ts';

interface Placed {
  id: Id;
  base: Sha;
  sha: Sha;
}

/**
 * One step with the tasks of a project that may merge now, in their order. `keep`: those that this step
 * needs from now on, the others are free. True when another step makes sense at once.
 */
export type MergeSome = (projectId: Id, tasks: readonly TaskRecord[], keep: (ids: readonly Id[]) => void, signal: AbortSignal) => Promise<boolean>;

/**
 * Merges tasks on top of each other, checks the last merge and lands all of them at once. When it fails,
 * the next steps check less and less of the same stack, until it is clear which task fails by itself.
 *
 * The stack is made of commits only. No branch of a task moves before it stands on the base branch alone:
 * its worker would otherwise get work of others that may never be merged.
 */
export const createStacks = (parts: MergeParts, merge: Merge): MergeSome => {
  const { core, git, readBase, check, review, report } = parts;
  const { store, clock, log } = core;
  /** By project. How often the base branch has moved since the last landing. */
  const moves = new Map<Id, number>();
  /** Projects where a step with several tasks broke down. The next one is with a single task, which says what is wrong with it. */
  const alone = new Set<Id>();

  /** The task on top of others. Null when it has to wait for the next round, or can't go on for a reason that is settled then. */
  const placeOn = async (taskId: Id, project: ProjectRecord, latest: Sha, at: Sha, signal: AbortSignal): Promise<Sha | null> => {
    const { rootPath } = project;
    const tip = await merge.tipOf(taskId, project, latest, signal);
    if (tip === null) return null;
    const { headSha, branch } = need(store.read.task(taskId), 'task');
    // One below it brings all of its work along. Once that has landed, there is nothing left to merge.
    if (await git.isAncestor(rootPath, headSha as Sha, at)) return null;
    const mergeWith = (base: Sha) => git.mergeCommits(rootPath, tip, base, `Merge commit '${base}' into ${branch}\n`);
    try {
      const merged = await mergeWith(at);
      if (merged.ok) return merged.sha;
      if ((await mergeWith(latest)).ok) return null;
    } catch (error) {
      // Such as a Git that is too old for this. It still gets its turn alone.
      if (!signal.aborted) log('warn', 'A task could not be put on top of others', { taskId, ...describeError(error) });
      return null;
    }
    // It conflicts with the base branch itself, so its worker gets it back.
    await merge.onBase(taskId, project, latest, signal);
    return null;
  };

  const build = async (project: ProjectRecord, tasks: readonly TaskRecord[], latest: Sha, config: ProjectConfig, signal: AbortSignal): Promise<Placed[]> => {
    for (const [sha, { projectId }] of merge.failed) if (projectId === project.id) merge.failed.delete(sha);
    const configAt = (sha: Sha) => git.readFileAt(project.rootPath, sha, CONFIG_FILE);
    const stack: Placed[] = [];
    let at = latest;
    for (const { id } of tasks) {
      if (signal.aborted) return [];
      report(signal, 'merging with the base branch and the tasks before it');
      try {
        const sha = stack.length === 0 ? await merge.onBase(id, project, latest, signal) : await placeOn(id, project, latest, at, signal);
        if (sha === null || !(await merge.isAllowed(id, project, config, at, sha))) continue;
        stack.push({ id, base: at, sha });
        // The next one has to be checked and judged by the new rules, once they are on the base branch.
        if ((await configAt(sha)) !== (await configAt(at))) break;
        at = sha;
      } catch (error) {
        if (signal.aborted) return [];
        merge.stopped(id, error);
      }
    }
    return stack;
  };

  /** Null when one of them was cancelled in the meantime. */
  const save = (tasks: readonly TaskRecord[], stack: readonly Placed[]): TaskRecord[] | null =>
    store.tx(w => {
      const at = clock();
      if (stack.some(({ id }) => w.task(id)?.state !== 'merging') || !isDecidedHere(w, (tasks[0] as TaskRecord).projectId)) return null;
      const top = stack.length < 2 ? null : (stack.at(-1) as Placed).sha;
      for (const { id } of tasks) {
        const place = top === null ? undefined : stack.find(placed => placed.id === id);
        const { stackTopSha: before, state } = need(w.task(id), 'task');
        if (state !== 'merging' || (!place && before === null)) continue;
        w.updateTask(id, { stackSha: place?.sha ?? null, stackBaseSha: place?.base ?? null, stackTopSha: place ? top : null }, at);
        emitTask(w, id, at);
      }
      return stack.map(({ id }) => need(w.task(id), 'task'));
    });

  const moved = (taskIds: readonly Id[], project: ProjectRecord): true => {
    const times = (moves.get(project.id) ?? 0) + 1;
    moves.set(project.id, times);
    if (times < MAX_MOVES) return true;
    moves.delete(project.id);
    merge.keepsMoving(taskIds, project);
    return true;
  };

  const land = async (tasks: readonly TaskRecord[], project: ProjectRecord): Promise<true> => {
    if ((await merge.land(tasks, project)) === 'again') return moved(tasks.map(({ id }) => id), project);
    moves.delete(project.id);
    return true;
  };

  /**
   * From here on there is no way back for any of them, so all or none. `dropped`: one may not merge any more,
   * and the check says nothing about the others without it. `unchecked`: something has changed during the check.
   */
  const record = (tasks: readonly TaskRecord[], config: ProjectConfig, signal: AbortSignal): 'recorded' | 'dropped' | 'unchecked' =>
    store.tx(w => {
      if (signal.aborted || !isDecidedHere(w, (tasks[0] as TaskRecord).projectId)) return 'dropped';
      const at = clock();
      const top = tasks.at(-1) as TaskRecord;
      const sha = top.stackSha as Sha;
      const runs = w.gateRuns({ taskId: top.id, sha });
      let end: 'recorded' | 'dropped' | 'unchecked' = 'recorded';
      for (const { id, stackSha } of tasks) {
        const now = need(w.task(id), 'task');
        if (now.state !== 'merging' || now.stackSha !== stackSha || w.activeHolds({ taskId: id }, at).length > 0 || w.pendingApprovals({ taskId: id }).length > 0) {
          end = 'dropped';
          continue;
        }
        const result = merge.canLand(w, now, config, { sha, runs });
        if (result.ok) continue;
        if (result.blockers.some(({ code }) => code !== 'owner_approval')) return 'unchecked';
        review.ask(w, now, now.headSha as Sha, at);
        end = 'dropped';
      }
      if (end === 'recorded') for (const { id } of tasks) step(w, id, { t: 'merge_recorded' }, at, { patch: { stackTopSha: sha } });
      return end;
    });

  const several: MergeSome = async (projectId, tasks, keep, signal) => {
    const project = need(store.read.project(projectId), 'project');
    const { rootPath, baseBranch } = project;
    const latest = await git.head(rootPath, baseBranch);
    const { config } = await readBase(projectId, latest);
    const only = async ({ id }: TaskRecord): Promise<false> => {
      keep([id]);
      await merge.one(id, signal);
      return false;
    };
    // It says so for the first one, as it does for a single task.
    if (!config) return only(tasks[0] as TaskRecord);

    const stack = stackOn(tasks, latest) ?? save(tasks, await build(project, tasks, latest, config, signal));
    if (stack === null || signal.aborted) return true;
    if (stack.length === 0) return false;
    const part = stackPart(stack, sha => {
      if (merge.failed.has(sha)) return 'failed';
      const { id } = stack.find(task => task.stackSha === sha) as TaskRecord;
      const { passed, failed } = gateEvidence(config, sha, store.read.gateRuns({ taskId: id, sha }), 'here');
      return passed ? 'passed' : failed.length > 0 ? 'failed' : null;
    });
    const chosen = stack.slice(0, part);
    const ids = chosen.map(({ id }) => id);
    if (chosen.length === 1) return only(chosen[0] as TaskRecord);
    keep(ids);

    const { id: taskId, stackSha } = chosen.at(-1) as TaskRecord;
    const sha = stackSha as Sha;
    const priority = Math.max(...chosen.map(task => task.priority));
    const verdict = await check({ project, taskId, priority, phase: 'merge', sha, base: latest, config }, signal);
    if (verdict.kind === 'aborted' || verdict.kind === 'waiting') return false;
    if (verdict.kind !== 'passed') {
      merge.failed.set(sha, { projectId, verdict });
      return true;
    }
    if ((await git.head(rootPath, baseBranch)) !== latest) return moved(ids, project);
    const end = record(chosen, config, signal);
    if (end === 'dropped') return true;
    if (end === 'unchecked') return moved(ids, project);
    return land(ids.map(id => need(store.read.task(id), 'task')), project);
  };

  return async (projectId, tasks, keep, signal) => {
    const project = store.read.project(projectId);
    if (!project || project.archivedAt !== null || !isDecidedHere(store.read, projectId)) return false;
    // After a crash, or when nobody could tell how the last step ended. All of them landed, or none.
    const [first] = tasks as [TaskRecord];
    if (first.mergeRecorded && first.stackTopSha !== null) {
      const same = store.read.tasks({ projectId, states: ['merging'] }).filter(task => task.mergeRecorded && task.stackTopSha === first.stackTopSha);
      const stack = wholeStack(same);
      const isFree = same.every(({ id }) => tasks.some(task => task.id === id));
      if (stack && isFree) {
        keep(stack.map(({ id }) => id));
        return land(stack, project);
      }
    }
    const free = tasks.filter(task => !task.mergeRecorded || task.stackTopSha === null);
    const next = free[0];
    if (!next) return false;
    if (next.mergeRecorded || free.length === 1 || alone.delete(projectId)) {
      keep([next.id]);
      await merge.one(next.id, signal);
      return false;
    }
    try {
      return await several(projectId, free, keep, signal);
    } catch (error) {
      if (signal.aborted) return false;
      log('error', 'Several tasks could not be merged together', { taskIds: free.map(({ id }) => id), ...describeError(error) });
      alone.add(projectId);
      return true;
    }
  };
};
