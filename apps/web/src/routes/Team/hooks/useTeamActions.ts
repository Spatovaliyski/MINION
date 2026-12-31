import type { Id, RoleInput } from '@orc/contracts';
import { useAction } from 'hooks/useAction';
import * as React from 'react';
import { TeamService } from '../services/Team';

export type RoleChange = { name: string; role: RoleInput };

/** Changes a project's team. Each call resolves false when it failed, after telling the user. */
export const useTeamActions: (projectId: Id) => {
  busy: boolean;
  /** One after another, stopping at the first failure. What was saved before it stays. */
  saveRoles: (changes: readonly RoleChange[]) => Promise<boolean>;
  deleteRole: (name: string) => Promise<boolean>;
  saveRules: (rules: string) => Promise<boolean>;
} = projectId => {
  const { busy, run } = useAction();
  const [service] = React.useState(() => new TeamService());

  return {
    busy,
    saveRoles: async changes => {
      const saved = await run(async () => {
        for (const { name, role } of changes) await service.saveRole(projectId, name, role);
      });
      return saved !== null;
    },
    deleteRole: async name => (await run(() => service.deleteRole(projectId, name))) !== null,
    saveRules: async rules => (await run(() => service.saveRules(projectId, rules))) !== null,
  };
};
