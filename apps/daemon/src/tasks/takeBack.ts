import { isCritical, isTaskOver, OrcError, type Id, type ProjectRecord, type Sha, type TaskRecord, type Writer } from '@orc/contracts';
import { commitSubject, taskBranch, type Git } from '@orc/git';
import type { Core } from '../core.ts';
import { emitProject, needMainProject } from '../emit.ts';
import type { Merging } from '../merging/merging.ts';
import { describeError } from '../log.ts';
import { emitTask, needTask, step, tellLead } from './steps.ts';
import { cut, quoted } from './text.ts';

const TITLE = 'Take back: ';
const MAX_TITLE = 200;
/** Of the files where later work is in the way. */
const MAX_FILES = 20;

/**
 * Takes the changes of a merged task out of the base branch again, as a task of its own. The app makes the commit, and the owner's press
 * counts for exactly that one: it has to pass the checks like every other. What later work has changed as well, a worker sorts out.
 */
export const createTakeBack = ({ store, clock, newId, log }: Core, git: Pick<Git, 'head' | 'takeOut'>, { review, check, flags }: Pick<Merging, 'review' | 'check' | 'flags'>) => {
  /** The press counts for the files that were protected when the owner let them in. One that only became so later, they have to see. */
  const isAgreed = async (project: ProjectRecord, merged: TaskRecord, onto: Sha, sha: Sha): Promise<boolean> => {
    const known = new Set(merged.flags.filter(isCritical).map(({ path }) => path));
    return (await flags(project, onto, sha))?.filter(isCritical).every(({ path }) => known.has(path)) ?? false;
  };

  const needMerged = (task: TaskRecord, others: readonly TaskRecord[]): void => {
    if (task.state !== 'merged') throw new OrcError('conflict', 'Only merged work can be taken back');
    const other = others.find(({ takesBack, state }) => takesBack === task.id && state !== 'cancelled');
    if (other) throw new OrcError('conflict', other.state === 'merged' ? 'This work was taken back already' : 'This work is being taken back already');
  };

  const tell = (w: Writer, task: TaskRecord, id: Id, isConflict: boolean, at: number): void => {
    const waiting = w.dependents(task.id).filter(other => !isTaskOver(needTask(w, other).state));
    const lines = [
      `The owner takes back the merge of task ${task.id}, so its changes leave the base branch again. It is called:\n${quoted(task.title)}`,
      isConflict ? `Later work changed the same places, so a worker does it in task ${id}.` : `Task ${id} does that as soon as its checks pass.`,
      "Don't build it again unless the owner asks.",
    ];
    if (waiting.length > 0) lines.push(`These open tasks build on it: ${waiting.join(', ')}. Change or cancel them if they make no sense without it.`);
    tellLead(w, newId, { key: `took-back:${id}`, task, body: lines.join('\n'), badge: 'update', wakes: waiting.length > 0 }, at);
  };

  /** Resolves with the new task. */
  return async (taskId: Id): Promise<Id> => {
    const merged = needTask(store.read, taskId);
    const { mergeSha, mergeBaseSha, projectId, role } = merged;
    const project = needMainProject(store.read, projectId);
    const { rootPath, baseBranch } = project;
    needMerged(merged, store.read.tasks({ projectId }));
    if (mergeSha === null || mergeBaseSha === null) throw new OrcError('rule_broken', "MINION doesn't know where this merge began, so it can't take it back by itself");

    const id = newId();
    const title = cut(`${TITLE}${merged.title}`, MAX_TITLE);
    const branch = taskBranch(id, title);
    const onto = await git.head(rootPath, baseBranch);
    const message = `${commitSubject(id, title)}\n\nTakes back the merge ${mergeSha}.\n\nTask: ${id}\n`;
    const made = await git.takeOut(rootPath, { merge: mergeSha, before: mergeBaseSha, onto, branch, message });
    if (!made.ok && made.why === 'nothing') throw new OrcError('conflict', `${baseBranch} doesn't contain these changes any more`);

    const agreed = made.ok && (await isAgreed(project, merged, onto, made.sha));
    const files = made.ok ? [] : made.files;
    const brief = [
      `The owner wants the changes of an earlier task out of ${baseBranch} again. It was merged as commit ${mergeSha}, on top of ${mergeBaseSha}. \`git diff ${mergeBaseSha} ${mergeSha}\` shows exactly what to take out. The earlier task is called:\n${quoted(merged.title)}`,
      made.ok
        ? 'MINION has made a commit on your branch that takes them out. You get this only if something is wrong with it: put that right, and keep everything else.'
        : `Take them out by hand and keep all later work. Later work changed the same places in:\n${files.slice(0, MAX_FILES).map(file => quoted(file)).join('\n')}${files.length > MAX_FILES ? `\nand ${files.length - MAX_FILES} more files` : ''}`,
    ].join('\n\n');

    store.tx(w => {
      const at = clock();
      needMainProject(w, projectId);
      // Two presses at the same moment.
      needMerged(needTask(w, taskId), w.tasks({ projectId }));
      w.createTask({ id, projectId, role, title, brief, acceptance: 'None of these changes is left, later work still works, and all checks pass.', takesBack: taskId, createdAt: at });
      emitTask(w, id, at, 'task.created');
      if (made.ok) {
        w.updateTask(id, { branch, baseSha: onto, headSha: made.sha }, at);
        if (agreed) review.agree(w, needTask(w, id), made.sha, at);
        step(w, id, { t: 'taken_back' }, at);
      }
      tell(w, merged, id, !made.ok, at);
      emitProject(w, projectId, at);
    });
    if (made.ok) check(id).catch((error: unknown) => log('error', 'A task could not be checked', { taskId: id, ...describeError(error) }));
    return id;
  };
};
