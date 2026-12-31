import { OrcError, type AccountRecord, type AccountStatus, type EventMap, type Id, type Identity, type SignIn, type SignInMethod } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitAccount } from '../emit.ts';
import { describeError } from '../log.ts';
import { adoptLogin, removeRow, type Logins, type Providers } from './logins.ts';
import type { AccountQueue } from './queue.ts';
import { forProvider, needAccount } from './records.ts';

type Phase = EventMap['account.sign_in']['phase'];

export interface SignIns {
  /** The page to open, when the provider's program doesn't open it itself. */
  start(accountId: Id, method: SignInMethod): Promise<string | null>;
  /** Resolves when the attempt is over and stored, also when there was none. */
  cancel(accountId: Id): Promise<void>;
  cancelAll(): Promise<void>;
}

export interface SignInParts {
  core: Core;
  providers: Providers;
  queue: AccountQueue;
  logins: Logins;
  /** Throws `busy` while an agent works on the account. */
  refuseInUse(accountId: Id): void;
  onSignedIn(accountId: Id): void;
}

/** Sign-ins of subscriptions. The database allows one at a time per provider. */
export const createSignIns = ({ core, providers, queue, logins, refuseInUse, onSignedIn }: SignInParts): SignIns => {
  const { store, clock, log } = core;
  const attempts = new Map<Id, { cancel(): void; over: Promise<void> }>();

  const end = (accountId: Id, phase: Phase, status: AccountStatus | null): void =>
    store.tx(w => {
      const at = clock();
      if (status) w.updateAccount(accountId, { status });
      w.emit({ type: 'account.sign_in', payload: { accountId, phase }, projectId: null, at });
      emitAccount(w, accountId, at);
    });

  /**
   * The login that was just made belongs to `duplicateOf` already. An account that never had one of
   * its own goes away completely. One that did keeps its roles and history and waits for the right login.
   */
  const dropDuplicate = async (account: AccountRecord, duplicateOf: Id): Promise<void> => {
    let isGone = false;
    if (account.identity === null) {
      try {
        await logins.discard(account);
        isGone = true;
      } catch (error) {
        log('error', 'The folder of a second login could not be deleted', { accountId: account.id, ...describeError(error) });
      }
    } else await logins.signOut(account);
    store.tx(w => {
      const at = clock();
      w.updateAccount(account.id, { status: 'signed_out' });
      w.emit({ type: 'account.sign_in', payload: { accountId: account.id, phase: 'duplicate', duplicateOf }, projectId: null, at });
      if (isGone) removeRow(w, account.id, at);
      else emitAccount(w, account.id, at);
    });
  };

  /** `before`: the account as it was when the sign-in started. */
  const settle = async (before: AccountRecord, isDone: boolean, isCancelled: boolean): Promise<void> => {
    const { id } = before;
    let phase: Phase = isCancelled ? 'cancelled' : 'failed';
    let status = before.status;
    let identity: Identity | null = null;
    // A sign-in that was given up can have ended the login from before.
    if (isDone || before.status === 'ready') {
      try {
        identity = await providers[before.provider].whoAmI(forProvider(before));
        if (!identity && status === 'ready') status = 'expired';
      } catch (error) {
        log('warn', 'Could not check an account after a sign-in', { accountId: id, ...describeError(error) });
      }
    }
    if (!identity) return end(id, phase, status);

    if (isDone) phase = 'finished';
    const found = identity;
    const duplicateOf = store.tx(w => {
      const at = clock();
      const other = adoptLogin(w, id, found, at);
      if (other !== null) return other;
      if (isDone) w.clearStartFailures(id);
      w.emit({ type: 'account.sign_in', payload: { accountId: id, phase }, projectId: null, at });
      emitAccount(w, id, at);
      return null;
    });
    if (duplicateOf !== null) await dropDuplicate(before, duplicateOf);
    else if (isDone) onSignedIn(id);
  };

  return {
    start: async (accountId, method) => {
      const account = needAccount(store.read, accountId);
      if (account.auth !== 'subscription') throw new OrcError('invalid', 'This account uses an API key');
      refuseInUse(accountId);
      if (attempts.has(accountId)) throw new OrcError('conflict', 'A sign-in is already running for this account');
      end(accountId, 'started', 'signing_in');

      let running: SignIn | null = null;
      let isCancelled = false;
      const over = Promise.withResolvers<void>();
      attempts.set(accountId, {
        cancel: () => {
          isCancelled = true;
          running?.cancel();
        },
        over: over.promise,
      });
      const finish = async (isDone: boolean): Promise<void> => {
        try {
          await settle(account, isDone, isCancelled);
        } catch (error) {
          log('error', 'The end of a sign-in could not be stored', { accountId, ...describeError(error) });
        }
        attempts.delete(accountId);
        over.resolve();
      };
      try {
        running = await queue.run(accountId, () => providers[account.provider].startSignIn(forProvider(account), method));
      } catch (error) {
        await finish(false);
        throw error;
      }
      if (isCancelled) running.cancel();
      void running.finished.then(finish);
      return running.url;
    },
    cancel: async accountId => {
      const attempt = attempts.get(accountId);
      attempt?.cancel();
      await attempt?.over;
    },
    cancelAll: async () => {
      for (const attempt of attempts.values()) attempt.cancel();
      await Promise.all([...attempts.values()].map(attempt => attempt.over));
    },
  };
};
