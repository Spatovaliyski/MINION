import type { Id, ProjectMode } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** Chooses who answers in a project's chat: the team, or an agent alone. Resolves false when it failed, after telling the user. */
export const useProjectMode: (projectId: Id) => {
  busy: boolean;
  setMode: (mode: ProjectMode) => Promise<boolean>;
} = projectId => {
  const { busy, run } = useAction();
  const [projects] = React.useState(() => new ProjectsService());

  return { busy, setMode: async mode => (await run(() => projects.setMode(projectId, mode))) !== null };
};
