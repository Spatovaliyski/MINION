import type { AccountView, Id } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { TeamService } from '../services/Team';
import { accountsOf, everyonePlan, splitPlan } from '../team';

/** One that is signed in, where there is any: work must not wait for the others. */
const usable = (accounts: readonly AccountView[]): readonly AccountView[] => {
  const enabled = accounts.filter(account => account.enabled);
  const ready = enabled.filter(account => account.status === 'ready');
  return ready.length > 0 ? ready : enabled;
};

/**
 * Gives the roles of a project that have no account one, so that nobody has to be asked before the first
 * goal: two providers share the work, otherwise one account does all of it. False when a role is left
 * without one, or when it couldn't be saved.
 */
export const useStaffTeam: () => (projectId: Id, accounts: readonly AccountView[]) => Promise<boolean> = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new TeamService());

  return React.useCallback(
    async (projectId, accounts) => {
      try {
        const roles = await service.roles(projectId);
        if (roles.every(role => accountsOf(role, accounts).length > 0)) return true;
        const from = usable(accounts);
        if (from.length === 0) return false;
        const open = roles.filter(role => accountsOf(role, accounts).length === 0);
        const split = splitPlan(open, from);
        for (const { name, role } of split.length > 0 ? split : everyonePlan(open, from, from[0]!.id)) await service.saveRole(projectId, name, role);
        return true;
      } catch (error) {
        toastError(error);
        return false;
      }
    },
    [service, toastError],
  );
};
