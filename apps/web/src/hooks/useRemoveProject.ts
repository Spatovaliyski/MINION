import type { Id } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import { useOverview } from 'hooks/useLive';
import * as React from 'react';
import { useMatch, useNavigate } from 'react-router';
import { ProjectsService } from 'services/Projects';
import { paths } from 'utils/paths';

/**
 * Takes a project out of the app, and leaves its pages when one of them is on screen. The repository
 * stays. Resolves false when it failed, after telling the user.
 */
export const useRemoveProject: () => {
  busy: boolean;
  remove: (projectId: Id) => Promise<boolean>;
} = () => {
  const navigate = useNavigate();
  const overview = useOverview();
  const onScreen = useMatch('/projects/:projectId/*')?.params.projectId;
  const { busy, run } = useAction();
  const [service] = React.useState(() => new ProjectsService());

  const remove = async (projectId: Id) => {
    if ((await run(() => service.remove(projectId))) === null) return false;
    if (projectId !== onScreen) return true;
    // Not to the start page: the list may still hold this project for a moment.
    const next = overview?.projects.find(other => other.id !== projectId);
    await navigate(next ? paths.lead(next.id) : paths.newProject, { replace: true });
    return true;
  };

  return { busy, remove };
};
