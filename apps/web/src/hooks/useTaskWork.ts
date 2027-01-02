import { OrcError, type DiffPage, type ErrorCode, type Id } from '@orc/contracts';
import * as React from 'react';
import { TasksService } from 'services/Tasks';

/** An agent writes a file every few seconds at most, and each look costs the PC a moment. */
const LOOK_MS = 5_000;

const isSame = (a: DiffPage, b: DiffPage): boolean => a.baseSha === b.baseSha && a.headSha === b.headSha;

/**
 * What the agent of a task has changed so far, looked at again and again while this is on screen. For one
 * file or (path null) for all of them. What was loaded stays when a later look fails.
 */
export const useTaskWork = (
  taskId: Id,
  path: string | null,
): { diff: DiffPage | null; loading: boolean; error: ErrorCode | null; loadingMore: boolean; loadMore: () => Promise<void> } => {
  const [service] = React.useState(() => new TasksService());
  const [diff, setDiff] = React.useState<{ of: string; page: DiffPage } | null>(null);
  const [error, setError] = React.useState<ErrorCode | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const of = `${taskId} ${path ?? ''}`;
  const shown = diff?.of === of ? diff.page : null;

  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isOver = false;
    setError(null);
    const look = async () => {
      if (!document.hidden) {
        try {
          const page = await service.work(taskId, { path: path ?? undefined });
          if (isOver) return;
          // The same work: the pages that were added to it stay.
          setDiff(now => (now?.of === of && isSame(now.page, page) ? now : { of, page }));
          setError(null);
        } catch (error) {
          if (isOver) return;
          setError(error instanceof OrcError ? error.code : 'internal');
        }
      }
      timer = setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [service, taskId, path, of]);

  const loadMore = async () => {
    if (!shown?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await service.work(taskId, { path: path ?? undefined, cursor: shown.nextCursor });
      // Dropped when a newer look came in between: this page belongs to the one before.
      setDiff(now => (now?.of === of && isSame(now.page, page) ? { of, page: { ...now.page, patch: now.page.patch + page.patch, nextCursor: page.nextCursor } } : now));
    } catch (error) {
      setError(error instanceof OrcError ? error.code : 'internal');
    }
    setLoadingMore(false);
  };

  return { diff: shown, loading: shown === null && error === null, error, loadingMore, loadMore };
};
