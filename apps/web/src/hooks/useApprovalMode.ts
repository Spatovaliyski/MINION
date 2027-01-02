import type { ApprovalMode, Autonomy, Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { ProjectsService } from 'services/Projects';

/** Chooses who decides when an agent of the project asks to do something, alone or together with who merges. Each resolves false when it failed, after telling the user. */
export const useApprovalMode: (projectId: Id) => {
  busy: boolean;
  setApprovalMode: (mode: ApprovalMode) => Promise<boolean>;
  setAutonomy: (level: Autonomy) => Promise<boolean>;
} = projectId => {
  const { busy, run } = useAction();
  const [projects] = React.useState(() => new ProjectsService());

  return {
    busy,
    setApprovalMode: async mode => (await run(() => projects.setApprovalMode(projectId, mode))) !== null,
    setAutonomy: async level => (await run(() => projects.setAutonomy(projectId, level))) !== null,
  };
};
