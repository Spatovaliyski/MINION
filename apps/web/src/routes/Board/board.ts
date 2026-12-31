import type { TaskState, TaskView } from '@orc/contracts';
import type { ProjectData } from 'utils/liveViews';
import { ownerNeed } from 'utils/ownerNeed';

/** By what the owner needs to know, not one for each state. */
export type Column = 'needs_you' | 'waiting' | 'working' | 'checking' | 'review' | 'done';

/** What shares one column where there is no room for all of them side by side. */
export const COLUMN_GROUPS: readonly (readonly Column[])[] = [['needs_you'], ['waiting', 'working'], ['checking', 'review'], ['done']];

export const COLUMNS: readonly Column[] = COLUMN_GROUPS.flat();

const BY_STATE: Record<Exclude<TaskState, 'cancelled'>, Column> = {
  needs_owner: 'needs_you',
  ready: 'waiting',
  running: 'working',
  verifying: 'checking',
  merging: 'checking',
  review: 'review',
  merged: 'done',
  closed: 'done',
  accepted: 'done',
};

/** The order in which the scheduler takes them. */
const byTurn = (a: TaskView, b: TaskView) => b.priority - a.priority || a.createdAt - b.createdAt;
const newestFirst = (a: TaskView, b: TaskView) => b.updatedAt - a.updatedAt;

export interface BoardData {
  columns: Record<Column, TaskView[]>;
  cancelled: TaskView[];
}

/** Sorts the tasks of a project into columns. Whatever waits for the owner leaves its own column for the first. */
export const toBoard = (data: Pick<ProjectData, 'tasks' | 'approvals' | 'questions' | 'holds'>): BoardData => {
  const board: BoardData = { columns: { needs_you: [], waiting: [], working: [], checking: [], review: [], done: [] }, cancelled: [] };
  for (const task of data.tasks) {
    if (task.state === 'cancelled') board.cancelled.push(task);
    else board.columns[ownerNeed(task, data) ? 'needs_you' : BY_STATE[task.state]].push(task);
  }
  for (const column of COLUMNS) board.columns[column].sort(column === 'done' ? newestFirst : byTurn);
  board.cancelled.sort(newestFirst);
  return board;
};
