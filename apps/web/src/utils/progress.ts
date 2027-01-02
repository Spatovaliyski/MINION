import type { TaskView } from '@orc/contracts';
import { statusOf, type GoingViews } from './going';
import { isOver, type TaskStatus } from './taskStatus';

/**
 * One state for each task of a project, for TaskProgress. `done` is the project's own count of
 * the finished ones, so that every place shows the same. The open ones come from `tasks`.
 */
export const progressStatuses = (tasks: readonly TaskView[], views: Omit<GoingViews, 'sessions'>, done: number): TaskStatus[] => [
  ...Array<TaskStatus>(done).fill('done'),
  ...tasks.filter(task => !isOver(task)).map(task => statusOf(task, views)),
];
