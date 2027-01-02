import type { Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** Gives a project another name. Resolves false when that failed, after telling the user. */
export const useRenameProject: () => { busy: boolean; rename: (projectId: Id, name: string) => Promise<boolean> } = () => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new ProjectsService());
  return { busy, rename: async (projectId, name) => (await run(() => service.rename(projectId, name))) !== null };
};
