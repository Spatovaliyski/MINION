import { OrcError, type AccountRecord, type Id, type ProviderAccount, type Reader } from '@orc/contracts';
import { need } from '../emit.ts';

export const forProvider = ({ id, provider, auth, homeDir }: AccountRecord): ProviderAccount => ({ id, provider, auth, homeDir });

export const needAccount = (read: Reader, id: Id): AccountRecord => {
  const account = need(read.account(id), 'account');
  if (account.removedAt !== null) throw new OrcError('not_found', 'This account does not exist');
  return account;
};

/** Also for a task that was given to this account and whose worktree is still being prepared. */
const works = (read: Reader, id: Id, isCounted: (on: { machineId: Id | null }) => boolean): boolean =>
  read.openRemoteJobs({ direction: 'in' }).some(({ accountId }) => accountId === id) ||
  read.runningTurns({ accountId: id }).some(isCounted) ||
  read.tasks({ states: ['running'] }).some(task => isCounted(task) && read.openTaskSession(task.id)?.accountId === id);

/** Whether a program of this account can be running on this computer, be it for another one. */
export const isInUse = (read: Reader, id: Id): boolean => works(read, id, ({ machineId }) => machineId === null);

export const refuseWhileInUse = (read: Reader, id: Id): void => {
  if (works(read, id, () => true)) throw new OrcError('busy', 'An agent is working on this account. Try again when it has finished');
};
