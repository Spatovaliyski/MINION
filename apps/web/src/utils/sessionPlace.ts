import type { ProjectView, SessionView, TaskView } from '@orc/contracts';

/**
 * Where the agent of a conversation works. A worker has a folder and a branch of its own, everybody else reads
 * the project's folder, and so does a task that ends in a report. Which branch is checked out there is not
 * known. Null for what isn't known, or is gone, such as the folder of a merged task.
 */
export const sessionPlace = (
  { rootPath }: Pick<ProjectView, 'rootPath'>,
  session: Pick<SessionView, 'taskId'> | undefined,
  task: Pick<TaskView, 'kind' | 'branch' | 'worktree'> | undefined,
): { branch: string | null; folder: string | null } => {
  if (task) return { branch: task.branch, folder: task.worktree ?? (task.kind === 'report' ? rootPath : null) };
  return { branch: null, folder: session && session.taskId !== null ? null : rootPath };
};
