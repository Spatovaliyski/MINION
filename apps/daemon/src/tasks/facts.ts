import { existsSync } from 'node:fs';
import { quoteList } from '@orc/core';
import { MAX_FACT_FILES, OrcError, taskAddress, type BranchFacts, type DiffFile, type Id, type ProjectRecord, type Sha, type TaskRecord } from '@orc/contracts';
import type { Git } from '@orc/git';
import type { Core } from '../core.ts';
import { need, startsHere } from '../emit.ts';
import { describeError } from '../log.ts';
import { filesOf, landedLine } from './conflicts.ts';
import { post } from './post.ts';
import { emitTask, isOver } from './steps.ts';

/** The owner commits to the base branch as well, and nothing tells the app. */
const LOOK_MS = 30_000;
/** Files that a worker is told about by name. */
const MAX_NAMED = 10;

const factsOf = (files: readonly DiffFile[], rest: Pick<BranchFacts, 'headSha' | 'baseSha' | 'ahead' | 'behind' | 'conflicts'>): BranchFacts => ({
  ...rest,
  files: files.slice(0, MAX_FACT_FILES).map(({ path, added, removed }) => ({ path, added, removed })),
  fileCount: files.length,
  added: files.reduce((sum, { added }) => sum + (added ?? 0), 0),
  removed: files.reduce((sum, { removed }) => sum + (removed ?? 0), 0),
});

/**
 * What everybody may know about the branches of a project without reading them: the page, the Manager and the workers take it from here.
 * Counted in the background, one project after the other, and only when a commit has moved.
 */
export const createBranchFacts = ({ store, clock, newId, log }: Core, git: Git) => {
  const { read } = store;
  const waiting = new Set<Id>();
  /** Merged, and nobody has been told yet. */
  const landed = new Map<Id, { sha: Sha; baseSha: Sha }>();
  let isOn = false;
  let job: Promise<void> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe = (): void => {};

  const filesBetween = async (rootPath: string, from: Sha, to: Sha): Promise<DiffFile[]> => (await git.diff(rootPath, from, to, { pageChars: 0 })).files;

  const count = async ({ rootPath }: ProjectRecord, { id, headSha, facts }: TaskRecord, baseSha: Sha): Promise<void> => {
    if (headSha === null || (facts?.headSha === headSha && facts.baseSha === baseSha)) return;
    const [met, { ahead, behind }, { conflicts }] = await Promise.all([git.mergeBase(rootPath, baseSha, headSha), git.distance(rootPath, headSha, baseSha), git.joinTree(rootPath, headSha, baseSha)]);
    const counted = factsOf(await filesBetween(rootPath, met ?? baseSha, headSha), { headSha, baseSha, ahead, behind, conflicts });
    store.tx(w => {
      const now = w.task(id);
      // It has moved on, and the next look counts that.
      if (!now || now.headSha !== headSha || isOver(now)) return;
      const at = clock();
      w.updateTask(id, { facts: counted }, at);
      emitTask(w, id, at);
    });
  };

  /** What a worker has changed, whether it is committed or not. */
  const changedBy = async (task: TaskRecord): Promise<Set<string>> => {
    const files = new Set(filesOf(task));
    if (task.machineId === null && task.worktree !== null && existsSync(task.worktree)) for (const file of (await git.status(task.worktree)).dirty) files.add(file);
    return files;
  };

  /** Tells the workers that changed the same files, and nobody else. They read it with what comes next, no turn is started for it. */
  const tell = async (project: ProjectRecord, mergedId: Id, { sha, baseSha }: { sha: Sha; baseSha: Sha }): Promise<void> => {
    const files = await filesBetween(project.rootPath, baseSha, sha);
    store.tx(w => {
      const task = w.task(mergedId);
      if (task) w.updateTask(mergedId, { facts: factsOf(files, { headSha: sha, baseSha, ahead: 0, behind: 0, conflicts: [] }) }, clock());
    });
    const names = files.flatMap(({ path, oldPath }) => (oldPath === null ? [path] : [path, oldPath]));
    for (const task of read.tasks({ projectId: project.id, states: ['ready', 'running', 'verifying', 'review'] })) {
      if (task.kind === 'report' || task.branch === null) continue;
      const mine = await changedBy(task).catch(() => new Set(filesOf(task)));
      const both = names.filter(name => mine.has(name));
      if (both.length === 0) continue;
      store.tx(w => {
        const merged = need(w.task(mergedId), 'task');
        const now = w.task(task.id);
        if (!now || isOver(now)) return;
        const body = [
          `Another task has landed in ${project.baseBranch} and changed files that you have changed too:`,
          quoteList([landedLine(merged), ...both.slice(0, MAX_NAMED)]),
          ...(both.length > MAX_NAMED ? [`And ${both.length - MAX_NAMED} more files.`] : []),
          `Don't build the same again. The app brings it into your branch when you hand in, so don't merge it yourself. "git diff ${baseSha.slice(0, 12)} ${sha.slice(0, 12)}" shows it.`,
        ].join('\n');
        post(w, newId, { key: `landed:${mergedId}:${task.id}`, projectId: project.id, taskId: task.id, sender: 'system', recipient: taskAddress(task.id), body, badge: 'update', wakes: false }, clock());
      });
    }
  };

  const lookAt = async (projectId: Id): Promise<void> => {
    const project = read.project(projectId);
    if (!project || project.archivedAt !== null || !startsHere(read, projectId)) return;
    for (const [id, merge] of landed) {
      if (read.task(id)?.projectId !== projectId) continue;
      landed.delete(id);
      await tell(project, id, merge);
    }
    const tasks = read.tasks({ projectId, states: ['ready', 'running', 'verifying', 'review', 'merging', 'needs_owner'] }).filter(({ headSha }) => headSha !== null);
    if (tasks.length === 0) return;
    const baseSha = await git.head(project.rootPath, project.baseBranch);
    for (const task of tasks) if (isOn) await count(project, task, baseSha);
  };

  const run = async (): Promise<void> => {
    while (isOn && waiting.size > 0) {
      const projectId = waiting.values().next().value as Id;
      waiting.delete(projectId);
      try {
        await lookAt(projectId);
      } catch (error) {
        // Such as a folder that is away, or a Git that is too old. The facts stay as they were, and say for which commits.
        if (isOn) log(error instanceof OrcError ? 'info' : 'error', 'The facts of the branches of a project could not be counted', { projectId, ...describeError(error) });
      }
    }
  };
  const begin = (): void => {
    if (!isOn || job !== null) return;
    job = run().finally(() => {
      job = null;
      if (waiting.size > 0) begin();
    });
  };
  const add = (ids: Iterable<Id>): void => {
    for (const id of ids) waiting.add(id);
    setImmediate(begin);
  };
  const tick = (): void => {
    add(read.projects().map(({ id }) => id));
    timer = setTimeout(tick, LOOK_MS);
    timer.unref();
  };

  return {
    start: (): void => {
      isOn = true;
      unsubscribe = store.subscribe(events => {
        const moved = new Set<Id>();
        for (const event of events) {
          if (event.projectId === null) continue;
          if (event.type === 'merge.finished') {
            landed.set(event.payload.taskId, { sha: event.payload.sha, baseSha: event.payload.baseSha });
            moved.add(event.projectId);
          } else if (event.type === 'task.state' || event.type === 'task.updated') {
            const { headSha, facts } = event.payload.task;
            if (headSha !== null && facts?.headSha !== headSha) moved.add(event.projectId);
          }
        }
        if (moved.size > 0) add(moved);
      });
      tick();
    },
    stop: async (): Promise<void> => {
      isOn = false;
      unsubscribe();
      clearTimeout(timer);
      await job;
    },
  };
};
