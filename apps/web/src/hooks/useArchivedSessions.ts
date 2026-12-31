import type { Id, SessionView } from '@orc/contracts';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/**
 * The archived sessions of a project, which its snapshot leaves out. Read again when `version` changes. Fails soft:
 * what was there stays, and searching still finds them.
 */
export const useArchivedSessions: (projectId: Id, version: string) => readonly SessionView[] = (projectId, version) => {
  const [service] = React.useState(() => new ProjectsService());
  const [sessions, setSessions] = React.useState<readonly SessionView[]>([]);

  React.useEffect(() => {
    let cancelled = false;
    service.archivedSessions(projectId).then(
      list => {
        if (!cancelled) setSessions(list);
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
    // `version` is not read, but another value of it can mean another answer.
  }, [service, projectId, version]);

  return sessions;
};
