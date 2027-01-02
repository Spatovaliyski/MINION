import { transition } from '@orc/core';
import { isOwnersRole, LEAD_ROLE, isTaskDone, isTaskOver, OrcError, REVIEW_KEY, taskAddress, type Effect, type Id, type MessageBadge, type MessageRecord, type Ms, type Reader, type TaskEvent, type TaskPatch, type TaskRecord, type TaskState, type WaitReason, type Writer } from '@orc/contracts';
import { emitProject, emitSession, need, needProject } from '../emit.ts';
import { setChatWait } from '../lead/chatState.ts';
import { releaseHold } from './holds.ts';
import { post } from './post.ts';

/** A task of a removed project is not there for anybody. */
export const needTask = (read: Reader, id: Id): TaskRecord => {
  const task = need(read.task(id), 'task');
  needProject(read, task.projectId);
  return task;
};

export const isOver = ({ state }: Pick<TaskRecord, 'state'>): boolean => isTaskOver(state);

export const emitTask = (w: Writer, id: Id, at: Ms, type: 'task.created' | 'task.updated' = 'task.updated'): void => {
  const task = need(w.taskView(id), 'task');
  w.emit({ type, payload: { task }, projectId: task.projectId, at });
};

/** Why nobody works on it although it could go on. An empty list when that is over. */
export const setWait = (w: Writer, id: Id, reasons: WaitReason[], until: Ms | null, at: Ms): void => {
  const { projectId } = need(w.task(id), 'task');
  if (w.setTaskWait(id, reasons, until)) w.emit({ type: 'task.wait', payload: { taskId: id, reasons, until }, projectId, at });
};

const STATE: Record<TaskState, string> = {
  ready: 'waiting to start',
  running: 'being worked on',
  verifying: 'being checked',
  review: 'in review',
  merging: 'being merged',
  merged: 'merged',
  accepted: 'accepted',
  needs_owner: 'waiting for the owner',
  cancelled: 'cancelled',
  closed: 'closed',
};

/** Ends the conversation of a task. The next turn starts a new one from the handoff. */
export const endTaskSession = (w: Writer, taskId: Id, at: Ms): void => {
  const session = w.openTaskSession(taskId);
  if (!session) return;
  w.updateSession(session.id, { endedAt: at });
  emitSession(w, session.id, at);
};

/** Takes back what the Manager hasn't read, when there is nothing left to do about it. */
export const withdrawFromLead = (w: Writer, projectId: Id, isSettled: (message: MessageRecord) => boolean, at: Ms): void => {
  const settled = w.pendingMessages(projectId, 'lead').filter(isSettled);
  if (settled.length === 0) return;
  for (const { idempotencyKey } of settled) w.withdrawMessage(idempotencyKey);
  // With nothing left to wake it, nobody would look again why it waited.
  if (!w.pendingMessages(projectId, 'lead').some(({ wakes }) => wakes)) setChatWait(w, { projectId, role: LEAD_ROLE }, [], null, at);
};

/** The Manager would be woken for a review that is no longer possible, and read the changes for nothing. */
export const withdrawReview = (w: Writer, { id, projectId }: Pick<TaskRecord, 'id' | 'projectId'>, at: Ms): void =>
  withdrawFromLead(w, projectId, ({ taskId, idempotencyKey }) => taskId === id && idempotencyKey.startsWith(REVIEW_KEY), at);

/** Has the helper delete the folder and the conversation of a task. It is asked again at each connection until it has. */
const forgetThere = (w: Writer, { id, projectId, machineId, runEpoch }: TaskRecord, at: Ms): void => {
  if (machineId === null || w.machine(machineId)?.revokedAt !== null) return;
  w.addForget({ machineId, projectId, taskId: id, epoch: runEpoch, why: null, createdAt: at });
};

/**
 * Ends the tie between a task and the helper that had it: what that one still does for it can never count again. The next
 * turn begins a new conversation, from the handoff. Commits stay what they are, see `TaskRecord.fromHelper`.
 */
export const release = (w: Writer, id: Id, at: Ms): void => {
  const task = need(w.task(id), 'task');
  if (task.machineId === null) return;
  forgetThere(w, task, at);
  endTaskSession(w, id, at);
  w.updateTask(id, { machineId: null, runEpoch: task.runEpoch + 1 }, at);
  emitTask(w, id, at);
};

/**
 * The only way a task changes state here. `patch` and `endSession` belong to the same step, so that
 * the event carries the finished picture. Returns what the caller still has to do; holds are done.
 */
export const step = (w: Writer, id: Id, event: TaskEvent, at: Ms, { patch, endSession }: { patch?: TaskPatch; endSession?: boolean } = {}): Effect[] => {
  const task = need(w.task(id), 'task');
  const result = transition(task, event);
  if (!result.ok) throw new OrcError('illegal_transition', `This is not possible while the task is ${STATE[task.state]}`);
  w.applyTransition(id, task.state, result.next, at);
  if (patch) w.updateTask(id, patch, at);
  if (endSession) endTaskSession(w, id, at);
  if (task.state === 'review' && result.next.state !== 'review') withdrawReview(w, task, at);
  if (task.state === 'running' && result.next.state !== 'running') {
    // One turn there, one job. Whatever comes of it from now on counts for nothing.
    for (const job of w.openRemoteJobs({ direction: 'out', taskId: id })) if (job.kind !== 'check') w.endRemoteJob(job.machineId, job.id, event.t === 'cancelled' ? 'cancelled' : 'done', at);
  }
  if (isOver(result.next)) forgetThere(w, need(w.task(id), 'task'), at);
  if (result.effects.some(effect => effect.e === 'release_holds')) {
    for (const hold of w.activeHolds({ taskId: id }, at)) if (hold.taskId === id) releaseHold(w, hold.id, 'system', at);
  }
  const { state } = result.next;
  w.emit({ type: 'task.state', payload: { taskId: id, from: task.state, to: state, cause: event.t, task: need(w.taskView(id), 'task') }, projectId: task.projectId, at });
  // Its progress is counted from the tasks that are over.
  if (isOver(result.next)) emitProject(w, task.projectId, at);
  return result.effects;
};

/** Its role reports to the owner, so the Manager has no part in it. */
export const isOwnersTask = (read: Reader, { projectId, role }: Pick<TaskRecord, 'projectId' | 'role'>): boolean => isOwnersRole(read.role(projectId, role));

/** The owner has the first look at the result, because of the role or by choice, so the Manager isn't asked for a review. */
export const isReviewedByOwner = (read: Reader, task: Pick<TaskRecord, 'projectId' | 'role' | 'leadReviews'>): boolean =>
  isOwnersTask(read, task) || !(task.leadReviews ?? needProject(read, task.projectId).leadReviews);

/** Otherwise a stolen phone could let agents merge without anybody looking, as with the merge policy itself. */
export const requireStricter = (read: Reader, projectId: Id, leadReviews: boolean | undefined, arrivedAt: 'local' | 'remote'): void => {
  if (arrivedAt === 'remote' && leadReviews === true && needProject(read, projectId).mergePolicy !== 'manual') {
    throw new OrcError('forbidden', 'Work could then be merged without your approval, so you can only choose this on the computer');
  }
};

/** Some of these tasks are the Manager's. */
export const concernsLead = (w: Writer, ids: readonly Id[]): boolean => ids.some(id => !isOwnersTask(w, need(w.task(id), 'task')));

export const wakesLead = (effects: readonly Effect[]): boolean => effects.some(effect => effect.e === 'wake' && effect.who === 'lead');

/** The tasks that waited for this one, which is done by now, and for nothing else any more. */
export const freedBy = (w: Writer, id: Id): Id[] => {
  const isDone = (other: Id): boolean => isTaskDone(need(w.task(other), 'task').state);
  return w.dependents(id).filter(other => {
    const { state, dependsOn } = need(w.task(other), 'task');
    return state === 'ready' && dependsOn.every(isDone);
  });
};

/**
 * The owner has written something to the worker of this task that it hasn't read. Until it has, what
 * it submitted may not be what the owner wants, so nobody reviews that and nothing merges it.
 */
export const hasUnread = (read: Reader, { id, projectId }: Pick<TaskRecord, 'id' | 'projectId'>): boolean =>
  read.pendingMessages(projectId, taskAddress(id)).some(({ sender }) => sender === 'owner');

const BRIEF_KEY = 'brief:';
export const newBriefKey = (id: Id): string => `${BRIEF_KEY}${id}`;

/** The same for a change of the task itself, whoever made it: what was handed in answers the old text, so checking it is wasted. */
export const isOutdated = (read: Reader, task: Pick<TaskRecord, 'id' | 'projectId'>): boolean =>
  hasUnread(read, task) || read.pendingMessages(task.projectId, taskAddress(task.id)).some(({ idempotencyKey }) => idempotencyKey.startsWith(BRIEF_KEY));

/**
 * A report of the app to the Manager about one task. About a task of the owner's it goes to the owner,
 * who sees it in the history of the task. `always`: it concerns tasks of the Manager as well.
 */
export const tellLead = (
  w: Writer,
  newId: () => Id,
  report: { key: string; task: Pick<TaskRecord, 'id' | 'projectId' | 'role'>; body: string; badge?: MessageBadge; wakes: boolean; always?: boolean },
  at: Ms,
): void => {
  const { key, task, wakes, always = false, ...rest } = report;
  const isForOwner = !always && isOwnersTask(w, task);
  post(w, newId, { ...rest, key, projectId: task.projectId, taskId: task.id, sender: 'system', recipient: isForOwner ? 'owner' : 'lead', wakes: wakes && !isForOwner }, at);
};

/** What the Manager has to know after a task was merged or closed. */
export const afterEnd = (w: Writer, { id, projectId }: Pick<TaskRecord, 'id' | 'projectId'>): string[] => {
  if (w.isGoalOver(projectId)) {
    return ['None of your tasks was open any more after that. Unless you have planned more since: when the goal is not reached yet, plan what is missing. Otherwise tell the owner in two or three sentences what is done.'];
  }
  return freedBy(w, id).length > 0 ? ['Tasks that waited for it start by themselves.'] : [];
};

/** Wakes the Manager only when it has something to do now: to plan what depends on the result, or to finish the goal. */
export const tellEnded = (w: Writer, newId: () => Id, { key, task, body }: { key: string; task: TaskRecord; body: string }, at: Ms): void => {
  // Then it is for the Manager too, whoever the task belongs to by now.
  const always = task.planAfter || concernsLead(w, freedBy(w, task.id));
  const after = always || !isOwnersTask(w, task) ? afterEnd(w, task) : [];
  const wakes = task.planAfter || w.isGoalOver(task.projectId);
  tellLead(w, newId, { key, task, body: [body, ...after].join('\n'), badge: 'update', wakes, always }, at);
};
