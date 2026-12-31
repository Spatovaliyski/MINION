import type { Id, SessionView } from '@orc/contracts';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/**
 * Looks up a session that the project's snapshot leaves out because it is archived. Pass null
 * when the snapshot has it. Fails soft: without it only the title and the agent's name are missing.
 */
export const useArchivedSession = (projectId: Id, sessionId: Id | null): SessionView | null => {
  const [service] = React.useState(() => new ProjectsService());
  const [found, setFound] = React.useState<SessionView | null>(null);

  React.useEffect(() => {
    if (sessionId === null) return;
    let cancelled = false;
    service.earlierSessions(projectId).then(
      sessions => {
        if (!cancelled) setFound(sessions.find(session => session.id === sessionId) ?? null);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [service, projectId, sessionId]);

  return found?.id === sessionId ? found : null;
};
