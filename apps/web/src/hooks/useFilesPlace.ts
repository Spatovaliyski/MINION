import type { Id, TaskView } from '@orc/contracts';
import { useProject } from 'hooks/useLive';
import { useTaskAddress } from 'hooks/useTaskAddress';

/**
 * Whose files belong to the page: those of the task that is open over it, or else of the one it is about, or the project's own.
 * `data` is null until the project is there.
 */
export const useFilesPlace = (projectId: Id, ownTaskId: Id | null): { data: ReturnType<typeof useProject>['project']; task: TaskView | undefined; taskId: Id | null } => {
  const { project: data } = useProject(projectId);
  const address = useTaskAddress();
  const wanted = address.taskId ?? ownTaskId;
  // One that has not begun, or whose files are on another computer, has nothing to look at here.
  const task = data?.tasks.find(({ id, worktree, headSha, machineId }) => id === wanted && (machineId ?? null) === null && (worktree !== null || headSha !== null));
  return { data, task, taskId: task?.id ?? null };
};
