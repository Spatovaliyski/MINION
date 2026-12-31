import { OrcError, type AccountRecord, type Id, type ProviderAccount, type Reader } from '@orc/contracts';
import { need } from '../emit.ts';

export const forProvider = ({ id, provider, auth, homeDir }: AccountRecord): ProviderAccount => ({ id, provider, auth, homeDir });

export const needAccount = (read: Reader, id: Id): AccountRecord => {
  const account = need(read.account(id), 'account');
  if (account.removedAt !== null) throw new OrcError('not_found', 'This account does not exist');
  return account;
};

/** Also for a task that was given to this account and whose worktree is still being prepared. */
export const isInUse = (read: Reader, id: Id): boolean =>
  read.runningTurns({ accountId: id }).length > 0 ||
  read.tasks({ states: ['running'] }).some(task => read.openTaskSession(task.id)?.accountId === id);

export const refuseWhileInUse = (read: Reader, id: Id): void => {
  if (isInUse(read, id)) throw new OrcError('busy', 'An agent is working on this account. Try again when it has finished');
};
