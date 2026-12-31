import { OrcError, type DiffFile, type ErrorCode, type Id, type ReviewFlag, type Sha } from '@orc/contracts';
import * as React from 'react';
import { TasksService } from 'services/Tasks';

export interface TaskDiff {
  /** The commit it belongs to. Newer than the one asked for when the agent handed in more just now. */
  headSha: Sha;
  /** Always all changed files, also when only one is shown. */
  files: DiffFile[];
  flags: ReviewFlag[];
  /** The pages loaded so far. A page can end in the middle of a file. */
  patch: string;
  nextCursor: string | null;
}

/**
 * The changes of a task at one commit, for one file or (path null) for all of them. `sha` null
 * loads nothing. `stale` in `error`: the commit moved while the next page was read.
 */
export const useTaskDiff: (
  taskId: Id,
  sha: Sha | null,
  path: string | null,
) => { diff: TaskDiff | null; loading: boolean; error: ErrorCode | null; loadingMore: boolean; loadMore: () => Promise<void> } = (taskId, sha, path) => {
  const [service] = React.useState(() => new TasksService());
  const [diff, setDiff] = React.useState<TaskDiff | null>(null);
  const [loading, setLoading] = React.useState(sha !== null);
  const [error, setError] = React.useState<ErrorCode | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  // Goes up with every change of what is shown, so a late answer can't mix into another diff.
  const shown = React.useRef(0);

  React.useEffect(() => {
    const now = ++shown.current;
    setError(null);
    setLoadingMore(false);
    if (sha === null) {
      setDiff(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    service.diff(taskId, { path: path ?? undefined }).then(
      page => {
        if (now !== shown.current) return;
        setDiff(page);
        setLoading(false);
      },
      (error: unknown) => {
        if (now !== shown.current) return;
        setDiff(null);
        setError(error instanceof OrcError ? error.code : 'internal');
        setLoading(false);
      },
    );
    return () => {
      shown.current++;
    };
  }, [service, taskId, sha, path]);

  const loadMore = async () => {
    if (!diff?.nextCursor || loadingMore) return;
    const now = shown.current;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await service.diff(taskId, { path: path ?? undefined, cursor: diff.nextCursor });
      if (now === shown.current) setDiff({ ...diff, patch: diff.patch + page.patch, nextCursor: page.nextCursor });
    } catch (error) {
      if (now === shown.current) setError(error instanceof OrcError ? error.code : 'internal');
    }
    if (now === shown.current) setLoadingMore(false);
  };

  return { diff, loading, error, loadingMore, loadMore };
};
