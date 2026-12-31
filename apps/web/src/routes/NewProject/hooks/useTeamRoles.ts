import type { Id, Role } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { TeamService } from 'routes/Team/services/Team';

/** The roles of a project whose team is to be copied. Null id: nothing is read. `roles` is null until read. */
export const useTeamRoles: (projectId: Id | null) => { roles: readonly Role[] | null; loading: boolean } = projectId => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new TeamService());
  const [read, setRead] = React.useState<{ projectId: Id; roles: readonly Role[] | null } | null>(null);

  React.useEffect(() => {
    if (projectId === null) return;
    let cancelled = false;
    const load = async () => {
      try {
        const roles = await service.roles(projectId);
        if (!cancelled) setRead({ projectId, roles });
      } catch (error) {
        if (!cancelled) {
          setRead({ projectId, roles: null });
          toastError(error);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [projectId, service, toastError]);

  const isRead = read !== null && read.projectId === projectId;
  return { roles: isRead ? read.roles : null, loading: projectId !== null && !isRead };
};
