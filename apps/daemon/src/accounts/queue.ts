import type { Id } from '@orc/contracts';

export interface AccountQueue {
  /** Runs after everything that was asked for this account before. */
  run<T>(accountId: Id, work: () => Promise<T>): Promise<T>;
  isBusy(accountId: Id): boolean;
  /** Resolves when nothing is left. Never rejects. */
  idle(): Promise<void>;
}

/** Two programs that renew the same login at once can sign it out, so an account is asked one thing at a time. */
export const createAccountQueue = (): AccountQueue => {
  const last = new Map<Id, Promise<void>>();
  return {
    run: (accountId, work) => {
      const result = (last.get(accountId) ?? Promise.resolve()).then(work);
      const over = result.then(
        () => {},
        () => {},
      ).then(() => {
        if (last.get(accountId) === over) last.delete(accountId);
      });
      last.set(accountId, over);
      return result;
    },
    isBusy: accountId => last.has(accountId),
    idle: async () => {
      while (last.size > 0) await Promise.all(last.values());
    },
  };
};
