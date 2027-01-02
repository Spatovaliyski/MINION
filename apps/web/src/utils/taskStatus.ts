import { isTaskOver, type TaskState, type TaskView } from '@orc/contracts';

export type TaskStatus = 'working' | 'waiting' | 'backlog' | 'checking' | 'review' | 'merging' | 'needs_you' | 'done' | 'closed' | 'cancelled';
/** What a page can show for a task: its status, or that something about it broke. */
export type ShownStatus = TaskStatus | 'failed';

const BY_STATE: Record<TaskState, TaskStatus> = {
  ready: 'waiting',
  running: 'working',
  verifying: 'checking',
  review: 'review',
  merging: 'merging',
  merged: 'done',
  accepted: 'done',
  needs_owner: 'needs_you',
  closed: 'closed',
  cancelled: 'cancelled',
};

/** Nothing starts it until somebody takes it out of the backlog. */
export const isParked = ({ state, backlog }: Pick<TaskView, 'state' | 'backlog'>): boolean => backlog === true && state === 'ready';

/** The one word for what a worker's task is doing. */
export const taskStatus = (task: Pick<TaskView, 'state' | 'backlog'>): TaskStatus => (isParked(task) ? 'backlog' : BY_STATE[task.state]);

/** Nothing happens to the task any more. */
export const isOver = ({ state }: Pick<TaskView, 'state'>): boolean => isTaskOver(state);

/** A change that was handed in without a commit, so nothing was checked and nothing can be merged, only closed. A report never has one. */
export const isUnchanged = ({ kind, state, headSha }: Pick<TaskView, 'kind' | 'state' | 'headSha'>): boolean => kind === 'change' && headSha === null && (state === 'review' || state === 'closed');

/** It waits for a task that was cancelled. The Manager puts that right only for the roles that report to it. */
export const isYoursToUnblock = (task: Pick<TaskView, 'state' | 'wait' | 'reportsToOwner'>): boolean =>
  task.reportsToOwner && task.state === 'ready' && task.wait.some(({ code }) => code === 'dependency_cancelled');

/** The Manager isn't asked about its result, because of its role or because the owner chose that. */
export const isYoursToReview = ({ reportsToOwner, leadReviews }: Pick<TaskView, 'reportsToOwner' | 'leadReviews'>): boolean => reportsToOwner || !leadReviews;

/** The owner declined its merge. The Manager follows that up only where it reviews. */
export const isYoursToRevise = ({ kind, state, headSha, lastError, ...task }: Pick<TaskView, 'kind' | 'state' | 'headSha' | 'lastError' | 'reportsToOwner' | 'leadReviews'>): boolean =>
  isYoursToReview(task) && state === 'review' && kind === 'change' && headSha !== null && lastError !== null;

/** A report, or a result without a change, that nobody but the owner ends: the Manager only does that where it reviews. */
export const isYoursToClose = (task: Pick<TaskView, 'kind' | 'state' | 'headSha' | 'reportsToOwner' | 'leadReviews'>): boolean =>
  isYoursToReview(task) && task.state === 'review' && (task.kind === 'report' || isUnchanged(task));
