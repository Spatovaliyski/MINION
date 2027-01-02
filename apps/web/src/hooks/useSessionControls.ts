import type { Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';
import { SessionsService } from 'services/Sessions';

/** Stops and archives sessions. Each resolves false when it failed, after telling the user. */
export const useSessionControls: () => {
  busy: boolean;
  interrupt: (sessionId: Id) => Promise<boolean>;
  setArchived: (sessionId: Id, archived: boolean) => Promise<boolean>;
  /** All past sessions of the project at once. */
  archiveEnded: (projectId: Id) => Promise<boolean>;
} = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new SessionsService());
  const [projects] = React.useState(() => new ProjectsService());

  return {
    busy,
    interrupt: async sessionId => (await run(() => service.interrupt(sessionId))) !== null,
    setArchived: async (sessionId, archived) => (await run(() => service.setArchived(sessionId, archived))) !== null,
    archiveEnded: async projectId => (await run(() => projects.archiveEndedSessions(projectId))) !== null,
  };
};
