import { bindingClash, type AccountView, type Id, type Role } from '@orc/contracts';
import { useErrorToast } from 'hooks/useErrorToast';
import * as React from 'react';
import { TeamService } from 'routes/Team/services/Team';
import { accountsOf, toBindings, toInput, type AccountChoice } from 'routes/Team/team';

/** What the last step shows for a role. `isChosen`: the owner picked it, so it replaces what the role has. */
export interface RoleAccount {
  name: string;
  choice: AccountChoice | undefined;
  isChosen: boolean;
}

/** The choice first, then the other accounts of the role that may stay beside it. */
const bindingsWith = (role: Role, choice: AccountChoice, accounts: readonly AccountView[]) => {
  const chosen = accounts.find(account => account.id === choice.accountId);
  const others = [...role.bindings]
    .sort((a, b) => a.rank - b.rank)
    .filter(binding => {
      const account = accounts.find(row => row.id === binding.accountId);
      return binding.accountId !== choice.accountId && !(chosen && account && bindingClash([chosen, account]));
    });
  return toBindings([choice, ...others]);
};

const isFirstAlready = (role: Role, { accountId, model, effort }: AccountChoice) => {
  const first = [...role.bindings].sort((a, b) => a.rank - b.rank)[0];
  return first?.accountId === accountId && first.model === model && first.effort === effort;
};

/**
 * Gives the roles of a project that was just added their accounts. Takes the project at the call,
 * because it didn't exist when the page was drawn. False when a role is left without an account,
 * or when it couldn't be saved, so that the owner gets to look.
 */
export const useSaveAccounts: () => (projectId: Id, wanted: readonly RoleAccount[], accounts: readonly AccountView[]) => Promise<boolean> = () => {
  const { toastError } = useErrorToast();
  const [service] = React.useState(() => new TeamService());

  return React.useCallback(
    async (projectId, wanted, accounts) => {
      try {
        let isStaffed = true;
        // The team as it is now: a folder that was here before can come back with other roles.
        for (const role of await service.roles(projectId)) {
          const pick = wanted.find(row => row.name === role.name);
          const hasAccount = accountsOf(role, accounts).length > 0;
          if (pick?.choice && (pick.isChosen || !hasAccount)) {
            if (!isFirstAlready(role, pick.choice)) {
              await service.saveRole(projectId, role.name, { ...toInput(role), bindings: bindingsWith(role, pick.choice, accounts) });
            }
          } else if (!hasAccount) isStaffed = false;
        }
        return isStaffed;
      } catch (error) {
        toastError(error);
        return false;
      }
    },
    [service, toastError],
  );
};
