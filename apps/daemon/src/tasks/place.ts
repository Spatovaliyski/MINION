import { canChoosePlace, OrcError, THIS_COMPUTER, type Id, type Reader, type Writer } from '@orc/contracts';
import { need } from '../emit.ts';
import { isOver } from './steps.ts';

/** Only this computer and the helpers of the project can be chosen for a task. Whether one of those takes it is up to its owner, and it may wait for that. */
export const needPlace = (read: Reader, projectId: Id, place: Id): void => {
  if (place !== THIS_COMPUTER && !read.projectHelpers(projectId).some(({ machineId }) => machineId === place)) {
    throw new OrcError('invalid', 'This project does not use that computer. Turn it on for the project first');
  }
};

/** Null: as the project. */
export const choosePlace = (w: Writer, id: Id, place: Id | null, at: number): void => {
  const task = need(w.taskView(id), 'task');
  if (place === (task.runsOn ?? null)) return;
  if (!canChoosePlace(task)) throw new OrcError('conflict', 'This task has begun already, so it stays on the computer where its work is');
  if (place !== null) needPlace(w, task.projectId, place);
  w.updateTask(id, { runsOn: place }, at);
};

/** The open tasks that were chosen for one of these helpers. */
export const chosenFor = (read: Reader, projectId: Id, isOne: (machineId: Id) => boolean): Id[] =>
  read.tasks({ projectId }).flatMap(task => (!isOver(task) && task.runsOn !== null && task.runsOn !== THIS_COMPUTER && isOne(task.runsOn) ? [task.id] : []));
