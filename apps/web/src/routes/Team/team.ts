import { AUTO_MODEL, DIRECT_ROLE, LEAD_ROLE, libraryRole, TEAM_TEMPLATE, type AccountView, type LibraryRole, type ModelChoice, type ProviderId, type Role, type RoleBinding, type RoleInput } from '@orc/contracts';
import type { RoleChange } from './hooks/useTeamActions';

const NOT_BUILDING = new Set<LibraryRole['group']>(['strategy', 'research', 'games', 'design', 'management', 'content', 'specialist']);

/** Who gets which provider with the two-provider shortcut: Codex builds and tests, Claude does the rest. */
const providerFor = ({ name, access }: Role): ProviderId => {
  const group = libraryRole(name)?.group;
  return access === 'read' || name === 'designer' || (group && NOT_BUILDING.has(group)) ? 'claude' : 'codex';
};

const templateRank = (name: string) => {
  const index = TEAM_TEMPLATE.findIndex(template => template.name === name);
  return index === -1 ? TEAM_TEMPLATE.length : index;
};

/** The ready-made roles in their usual order, then the owner's own as the daemon lists them. */
export const sortRoles = (roles: readonly Role[]): Role[] => [...roles].sort((a, b) => templateRank(a.name) - templateRank(b.name));

/** The role's accounts, preferred first. One that was removed from the app is left out. */
export const accountsOf = (role: Pick<Role, 'bindings'>, accounts: readonly AccountView[]): AccountView[] =>
  [...role.bindings]
    .sort((a, b) => a.rank - b.rank)
    .flatMap(binding => accounts.find(account => account.id === binding.accountId) ?? []);

/** One account of a role before it has its place in the order. */
export type AccountChoice = Omit<RoleBinding, 'rank'>;

/** What a newly added account starts with. Auto goes by a task, and the Manager and an agent without a team have none. */
const defaultModel = (roleName: string): ModelChoice => (roleName === LEAD_ROLE || roleName === DIRECT_ROLE ? null : AUTO_MODEL);

export const newChoice = (roleName: string, accountId: string): AccountChoice => ({ accountId, model: defaultModel(roleName) });

export const toBindings = (choices: readonly AccountChoice[]): RoleInput['bindings'] =>
  choices.map(({ accountId, model, effort }, rank) => ({ accountId, rank, model, ...(effort && { effort }) }));

/** Without who it reports to, whom it may ask and whether it is on, so these stay as they are now. */
export const toInput = ({ title, access, instructions, bindings }: Role): RoleInput => ({
  title,
  access,
  instructions,
  bindings,
});

const choicesOf = (role: Role, accounts: readonly AccountView[]): AccountChoice[] =>
  accountsOf(role, accounts).map(({ id }) => role.bindings.find(binding => binding.accountId === id)!);

/** The role with another account first. The ones that step in stay, without one of the same kind: a role can have only one. */
export const withFirstAccount = (role: Role, accounts: readonly AccountView[], accountId: string): RoleInput => {
  const choices = choicesOf(role, accounts);
  const first = accounts.find(({ id }) => id === accountId);
  const isSameKind = (id: string) => accounts.some(account => account.id === id && account.provider === first?.provider && account.auth === first.auth);
  const chosen = choices.find(choice => choice.accountId === accountId) ?? newChoice(role.name, accountId);
  return { ...toInput(role), bindings: toBindings([chosen, ...choices.filter(choice => !isSameKind(choice.accountId))]) };
};

/** The role with another model or effort on its first account. */
export const withFirstChoice = (role: Role, accounts: readonly AccountView[], patch: Pick<AccountChoice, 'model' | 'effort'>): RoleInput => ({
  ...toInput(role),
  bindings: toBindings(choicesOf(role, accounts).map((choice, index) => (index === 0 ? { ...choice, ...patch } : choice))),
});

export { roleNameFor as nameFor } from '@orc/contracts';

/** The account a shortcut picks for a provider: one that is signed in, a subscription before a key. */
export const pickAccount = (accounts: readonly AccountView[], provider: ProviderId): AccountView | undefined => {
  const score = (account: AccountView) => (account.status === 'ready' ? 0 : 2) + (account.auth === 'subscription' ? 0 : 1);
  return accounts.filter(account => account.enabled && account.provider === provider).sort((a, b) => score(a) - score(b))[0];
};

const withoutAccount = (roles: readonly Role[], accounts: readonly AccountView[]) => roles.filter(role => accountsOf(role, accounts).length === 0);

/** One account for every role that has none. Chosen accounts are never replaced. */
export const everyonePlan = (roles: readonly Role[], accounts: readonly AccountView[], accountId: string): RoleChange[] =>
  withoutAccount(roles, accounts).map(role => ({ name: role.name, role: { ...toInput(role), bindings: toBindings([newChoice(role.name, accountId)]) } }));

/** Claude for some roles and Codex for the others, again only where no account is chosen. */
export const splitPlan = (roles: readonly Role[], accounts: readonly AccountView[]): RoleChange[] => {
  if (!pickAccount(accounts, 'claude') || !pickAccount(accounts, 'codex')) return [];
  return withoutAccount(roles, accounts).map(role => ({
    name: role.name,
    role: { ...toInput(role), bindings: toBindings([newChoice(role.name, pickAccount(accounts, providerFor(role))!.id)]) },
  }));
};
