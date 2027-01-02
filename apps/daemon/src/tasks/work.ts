import { OrcError, type DiffPage, type Id, type Ms, type Sha, type TaskRecord } from '@orc/contracts';
import { isCursorOf, type Git } from '@orc/git';
import { looksSecret } from '../brain/secrets.ts';
import type { Core } from '../core.ts';
import { needProject } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { redact } from '../redact.ts';
import { startOf } from './changes.ts';
import { needTask } from './steps.ts';

/** The page asks again and again, for several tasks and from several devices. */
const FRESH_MS: Ms = 2_000;
/** A reader who goes on with a long diff still gets the one they began with. */
const MAX_KEPT = 5;
const MAX_PLACES = 50;

export interface Look {
  /** Where the task began. For the project's own folder: its last commit. */
  from: Sha;
  tree: Sha;
}

/** What the agent of a task has changed so far, committed or not. */
export interface Work {
  /**
   * All that lies in the folder of this task, or in the project's own. Null when there is none on this computer.
   * `tree`: a reader who has just been shown that one goes on with it, which saves looking again.
   */
  look(of: TaskRecord | Id, tree?: Sha): Promise<Look | null>;
  /** Something has just been written in the folder of this task or project, so the next look is a new one. */
  lookAgain(id: Id): void;
  handlers: Pick<Handlers, 'taskWork'>;
}

export const createWork = ({ store: { read }, clock }: Pick<Core, 'store' | 'clock'>, git: Pick<Git, 'diff' | 'head' | 'mergeBase' | 'snapshot'>): Work => {
  /** By task or project. `looks`: the newest first. `next`: one that is under way, or its result while it is new. The last used is last. */
  const places = new Map<Id, { looks: Look[]; next: { at: Ms | null; look: Promise<Look | null> } | null }>();

  const take = async ({ projectId, worktree, baseSha }: TaskRecord): Promise<Look | null> => {
    const project = needProject(read, projectId);
    const found = worktree === null ? null : await git.snapshot(project.rootPath, worktree);
    if (found === null) return null;
    const { tree, head, mergeHead } = found;
    // While the base branch is being merged in, its changes lie in the folder as well, and are none of the task.
    const from = mergeHead === null ? await startOf(git, project, head, baseSha ?? head) : ((await git.mergeBase(project.rootPath, await git.head(project.rootPath, project.baseBranch), mergeHead)) ?? mergeHead);
    return { from, tree };
  };

  const takeProject = async (projectId: Id): Promise<Look | null> => {
    const { rootPath } = needProject(read, projectId);
    const found = await git.snapshot(rootPath, rootPath);
    return found && { from: found.head, tree: found.tree };
  };

  const lookAt = (of: TaskRecord | Id): Promise<Look | null> => {
    if (typeof of !== 'string' && (of.kind === 'report' || of.worktree === null || of.machineId !== null)) return Promise.resolve(null);
    const id = typeof of === 'string' ? of : of.id;
    const known = places.get(id) ?? { looks: [], next: null };
    places.delete(id);
    places.set(id, known);
    const [oldest] = places.keys();
    if (places.size > MAX_PLACES) places.delete(oldest!);
    if (known.next && (known.next.at === null || Math.abs(clock() - known.next.at) < FRESH_MS)) return known.next.look;

    const next: NonNullable<typeof known.next> = { at: null, look: typeof of === 'string' ? takeProject(of) : take(of) };
    known.next = next;
    next.look.then(
      look => {
        // Counted from its end, or a slow one would be repeated without a pause.
        next.at = clock();
        if (look) known.looks = [look, ...known.looks.filter(({ from, tree }) => from !== look.from || tree !== look.tree)].slice(0, MAX_KEPT);
      },
      () => {
        if (known.next === next) known.next = null;
      },
    );
    return next.look;
  };

  const page = async (task: TaskRecord, { path, cursor }: { path?: string | undefined; cursor?: string | undefined }): Promise<DiffPage> => {
    const earlier = cursor === undefined ? undefined : places.get(task.id)?.looks.find(({ from, tree }) => isCursorOf(cursor, from, tree, path));
    const look = earlier ?? (await lookAt(task));
    if (look === null) throw new OrcError('not_found', 'This task has no folder on this computer');
    // The patch of a file that usually holds secrets is for nobody, though the list names it.
    const diff = await git.diff(needProject(read, task.projectId).rootPath, look.from, look.tree, { ...(path !== undefined && { path }), ...(cursor !== undefined && { cursor }), hides: looksSecret });
    return { ...diff, patch: redact(diff.patch) };
  };

  return {
    look: async (of, tree) => places.get(typeof of === 'string' ? of : of.id)?.looks.find(look => look.tree === tree) ?? (await lookAt(of)),
    lookAgain: id => {
      const known = places.get(id);
      if (known) known.next = null;
    },
    handlers: { taskWork: ({ params: { id }, query }) => page(needTask(read, id), query) },
  };
};
