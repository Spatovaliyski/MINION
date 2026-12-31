import { AUTO_MODEL, type AccountView, type ModelInfo, type RoleBinding } from '@orc/contracts';

/** The model's name, or its id when the list doesn't have it. */
export const modelName = (id: string, models: readonly ModelInfo[]): string => models.find(model => model.id === id)?.name ?? id;

/** The latest models, and apart from them those that a newer one replaced. */
export const splitModels = <T extends { isOlder?: boolean | undefined }>(models: readonly T[]): { latest: T[]; older: T[] } => ({
  latest: models.filter(({ isOlder }) => !isOlder),
  older: models.filter(({ isOlder }) => isOlder),
});

export interface AutoModel {
  id: string;
  name: string;
  isOlder: boolean;
  /** The accounts on Auto that have it, preferred first. */
  aliases: string[];
}

/**
 * The models a task of a role can name: those of its accounts set to Auto, each once. Two accounts
 * of one provider share ids. Not those of an account that nothing starts on: the daemon refuses them. `isShared` says that more than one account adds to the list.
 */
export const autoModels = (bindings: readonly RoleBinding[], accounts: readonly AccountView[]): { models: AutoModel[]; isShared: boolean } => {
  const listed = [...bindings]
    .sort((a, b) => a.rank - b.rank)
    .filter(binding => binding.model === AUTO_MODEL)
    .flatMap(binding => accounts.find(account => account.id === binding.accountId && account.enabled && account.status === 'ready' && account.models.length > 0) ?? []);
  const byId = new Map<string, AutoModel>();
  for (const account of listed) {
    for (const { id, name, isOlder = false } of account.models) {
      const known = byId.get(id);
      if (known) known.aliases.push(account.alias);
      else byId.set(id, { id, name, isOlder, aliases: [account.alias] });
    }
  }
  return { models: [...byId.values()], isShared: listed.length > 1 };
};
