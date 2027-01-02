import type { TaskState, TaskView } from '@orc/contracts';
import type { ProjectData } from 'utils/liveViews';
import { fixingOf } from 'utils/fixing';
import { ownerNeed } from 'utils/ownerNeed';
import { isParked } from 'utils/taskStatus';

/** By what the owner needs to know, not one for each state. */
export type Column = 'needs_you' | 'backlog' | 'waiting' | 'working' | 'checking' | 'done';

/** What shares one column where there is no room for all of them side by side. */
export const COLUMN_GROUPS: readonly (readonly Column[])[] = [['needs_you'], ['backlog', 'waiting', 'working'], ['checking'], ['done']];

export const COLUMNS: readonly Column[] = COLUMN_GROUPS.flat();

const BY_STATE: Record<Exclude<TaskState, 'cancelled'>, Column> = {
  needs_owner: 'needs_you',
  ready: 'waiting',
  running: 'working',
  verifying: 'checking',
  merging: 'checking',
  // For minutes at most, so it has no column of its own. Its card says who looks at it.
  review: 'checking',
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
  /** Those the owner has taken off the board, whatever became of them. */
  cleared: TaskView[];
}

/** Work that came back stays with its agent, also in the moments before the agent goes on with it. */
const columnOf = (task: TaskView & { state: keyof typeof BY_STATE }): Column => (isParked(task) ? 'backlog' : fixingOf(task) ? 'working' : BY_STATE[task.state]);

/** Sorts the tasks of a project into columns. Whatever waits for the owner leaves its own column for the first. */
export const toBoard = (data: Pick<ProjectData, 'tasks' | 'approvals' | 'questions' | 'holds'>): BoardData => {
  const board: BoardData = { columns: { needs_you: [], backlog: [], waiting: [], working: [], checking: [], done: [] }, cancelled: [], cleared: [] };
  for (const task of data.tasks) {
    if (task.clearedAt !== undefined) board.cleared.push(task);
    else if (task.state === 'cancelled') board.cancelled.push(task);
    else board.columns[ownerNeed(task, data) ? 'needs_you' : columnOf({ ...task, state: task.state })].push(task);
  }
  for (const column of COLUMNS) board.columns[column].sort(column === 'done' ? newestFirst : byTurn);
  board.cancelled.sort(newestFirst);
  board.cleared.sort(newestFirst);
  return board;
};
