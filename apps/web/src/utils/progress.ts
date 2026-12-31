import type { TaskView } from '@orc/contracts';
import type { OverviewData } from './liveViews';
import { ownerNeed } from './ownerNeed';
import { isOver, taskStatus, type TaskStatus } from './taskStatus';

/**
 * One state for each task of a project, for TaskProgress. `done` is the project's own count of
 * the finished ones, so that every place shows the same. The open ones come from `tasks`.
 */
export const progressStatuses = (tasks: readonly TaskView[], views: Pick<OverviewData, 'approvals' | 'questions' | 'holds'>, done: number): TaskStatus[] => [
  ...Array<TaskStatus>(done).fill('done'),
  ...tasks.filter(task => !isOver(task)).map(task => (ownerNeed(task, views) ? 'needs_you' : taskStatus(task))),
];
