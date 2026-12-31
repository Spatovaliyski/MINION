import type { Id, ProjectUsage, SessionView } from '@orc/contracts';
import { useConnection } from 'hooks/useLive';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/**
 * The tokens of a project. They aren't part of the event stream, so they are read again whenever a
 * turn of these sessions has started or ended, and after the stream has caught up again. `usage` is
 * null until they are there, and while `projectId` is. A failed read keeps the old answer;
 * `isFailed` says that there is none to keep, and `retry` reads again.
 */
export const useProjectUsageState: (
  projectId: Id | null,
  sessions: readonly SessionView[],
) => { usage: ProjectUsage | null; isFailed: boolean; retry: () => void } = (projectId, sessions) => {
  const [service] = React.useState(() => new ProjectsService());
  const [state, setState] = React.useState<{ projectId: Id; usage: ProjectUsage | null } | null>(null);
  const [attempt, setAttempt] = React.useState(0);
  // While the stream was away, a turn can have started and ended without `running` ever showing it.
  const { catchUps } = useConnection();
  const running = sessions.flatMap(({ runningTurn }) => (runningTurn ? [runningTurn.id] : [])).join();

  React.useEffect(() => {
    if (projectId === null) return;
    let cancelled = false;
    service.usage(projectId).then(
      usage => {
        if (!cancelled) setState({ projectId, usage });
      },
      () => {
        if (!cancelled) setState(old => (old?.projectId === projectId && old.usage ? old : { projectId, usage: null }));
      },
    );
    return () => {
      cancelled = true;
    };
    // `running`, `catchUps` and `attempt` are not read, but another value of them can mean another answer.
  }, [service, projectId, running, catchUps, attempt]);

  const read = state !== null && state.projectId === projectId ? state : null;
  const retry = React.useCallback(() => {
    setState(null);
    setAttempt(count => count + 1);
  }, []);
  return { usage: read?.usage ?? null, isFailed: read !== null && read.usage === null, retry };
};

/** As `useProjectUsageState`, where the numbers are a side note and nothing is said without them. */
export const useProjectUsage: (projectId: Id | null, sessions: readonly SessionView[]) => ProjectUsage | null = (projectId, sessions) =>
  useProjectUsageState(projectId, sessions).usage;
