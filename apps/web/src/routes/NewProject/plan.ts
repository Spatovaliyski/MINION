import type { AccountView, NewTeam, Role, SetupView } from '@orc/contracts';
import { accountsOf, everyonePlan, splitPlan, type AccountChoice } from 'routes/Team/team';

/** A role that doesn't exist yet in this project, in the shape the plans of Team take. */
export const draftRole = ({ name, title, access, instructions }: NewTeam[number]): Role => ({
  projectId: '',
  name,
  title,
  access,
  instructions,
  bindings: [],
  reportsTo: 'lead',
  contacts: [],
  active: true,
});

/**
 * The account and model each role starts with: the two providers share the work where both are
 * there, otherwise one account does everything. A role that has accounts keeps its first one.
 */
export const planAccounts = (roles: readonly Role[], accounts: readonly AccountView[]): Record<string, AccountChoice> => {
  const usable = accounts.filter(account => account.enabled);
  const preferred = usable.find(account => account.status === 'ready') ?? usable[0];
  const split = splitPlan(roles, accounts);
  const changes = split.length > 0 ? split : preferred ? everyonePlan(roles, accounts, preferred.id) : [];

  return Object.fromEntries(
    roles.flatMap(role => {
      const planned = changes.find(change => change.name === role.name)?.role.bindings[0];
      const own = [...role.bindings].sort((a, b) => a.rank - b.rank).find(binding => binding.accountId === accountsOf(role, accounts)[0]?.id);
      const binding = planned ?? own;
      return binding ? [[role.name, { accountId: binding.accountId, model: binding.model, ...(binding.effort && { effort: binding.effort }) }]] : [];
    }),
  );
};

/** What to install, for a PC that lacks something agents need. Null when it has all of it. */
export const missingNeed = ({ ready, demo, programs }: SetupView): 'setup.need_git' | 'setup.need_agent' | null => {
  if (!ready) return 'setup.need_git';
  const agents = programs.filter(program => program.name !== 'git');
  // Simulated agents need no program.
  return demo || agents.length === 0 || agents.some(program => program.status === 'ok') ? null : 'setup.need_agent';
};
