import path from 'node:path';
import { OrcError, type AccountPatch, type AccountRecord, type AccountView, type Id, type Ms, type ProgramName } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitAccount, need } from '../emit.ts';
import type { Handlers } from '../http/routes.ts';
import { describeError } from '../log.ts';
import { createChecks } from './checks.ts';
import { adoptLogin, createLogins, removeRow, type Providers } from './logins.ts';
import { createAccountQueue } from './queue.ts';
import { forProvider, isInUse, needAccount, refuseWhileInUse } from './records.ts';
import { createSignIns } from './sign-in.ts';

/** A provider that doesn't answer must not keep the app from closing. */
const STOP_GRACE_MS = 5000;

export interface Accounts {
  handlers: Handlers;
  /** Another copy of these programs is used from now on. */
  programsChanged(names: readonly ProgramName[]): void;
  /** Whether a turn, check or sign-in goes on, so that a program of this account may be running. */
  isInUse(id: Id): boolean;
  /** For a turn outside of any project. No check runs beside it, and the account counts as in use until it ends. */
  hold<T>(id: Id, work: () => Promise<T>): Promise<T>;
  /** Checks every account once and then when it is due. */
  start(): void;
  /** Ends sign-ins, checks and the providers' programs. Turns have to be over. */
  stop(): Promise<void>;
}

/** Whatever a provider says about a key, the key itself is not in it. */
const withoutKey = (error: unknown, apiKey: string): OrcError =>
  error instanceof OrcError
    ? new OrcError(error.code, error.message.replaceAll(apiKey, '[hidden]'))
    : new OrcError('unavailable', 'The API key could not be stored');

/** The owner's logins at the providers: adding, signing in, checking and removing them. */
export const createAccounts = (core: Core, providers: Providers, options: { lookEveryMs?: Ms } = {}): Accounts => {
  const { store, platform, clock, newId, log, dataDir } = core;
  const accountsDir = path.join(dataDir, 'accounts');
  const queue = createAccountQueue();
  const logins = createLogins(core, providers, accountsDir);
  const checks = createChecks({ core, providers, queue, logins, ...options });
  /** How many turns outside of any project each account has. No stored turn tells of them. */
  const held = new Map<Id, number>();
  const refuseInUse = (id: Id): void => {
    if (held.has(id)) throw new OrcError('busy', 'An agent is working on this account. Try again when it has finished');
    refuseWhileInUse(store.read, id);
  };
  const signIns = createSignIns({ core, providers, queue, logins, refuseInUse, onSignedIn: checks.signedIn });

  const view = (id: Id): AccountView => need(store.read.accountView(id), 'account');
  const update = (id: Id, patch: AccountPatch): void =>
    store.tx(w => {
      w.updateAccount(id, patch);
      emitAccount(w, id, clock());
    });
  const liftBlocks = (ids: readonly Id[]): void =>
    store.tx(w => {
      for (const id of ids) {
        const { blocked } = need(w.accountView(id), 'account');
        w.clearStartFailures(id);
        if (blocked.length > 0) emitAccount(w, id, clock());
      }
    });
  /** For what the owner asks for. A sign-in holds the account until it is over. */
  const free = (id: Id): AccountRecord => {
    const account = needAccount(store.read, id);
    refuseInUse(id);
    if (account.status === 'signing_in') throw new OrcError('busy', 'Somebody is signing in to this account. Finish or cancel that first');
    return account;
  };

  return {
    handlers: {
      listAccounts: () => ({ accounts: store.read.accountViews() }),
      addAccount: async ({ body: { provider, auth, alias } }) => {
        const id = newId();
        const homeDir = path.join(accountsDir, id);
        await platform.privateDir(accountsDir);
        await platform.privateDir(homeDir);
        try {
          return store.tx(w => {
            const at = clock();
            const isCodex = provider === 'codex';
            w.createAccount({ id, alias, provider, auth, homeDir, createdAt: at, sandbox: isCodex ? 'needs_setup' : platform.claudeSandbox ? 'ready' : 'not_applicable' });
            if (isCodex) w.updateAccount(id, { sandboxNote: 'It is checked after the first sign-in' });
            emitAccount(w, id, at);
            return need(w.accountView(id), 'account');
          });
        } catch (error) {
          await platform.removeDir(homeDir, accountsDir);
          throw error;
        }
      },
      updateAccount: ({ params: { id }, body }) => {
        const account = needAccount(store.read, id);
        if (body.monthlyBudgetUsd && account.auth !== 'api_key') throw new OrcError('rule_broken', 'Only an account with an API key can have a budget');
        update(id, body);
        return view(id);
      },
      removeAccount: async ({ params: { id } }) => {
        needAccount(store.read, id);
        refuseInUse(id);
        await signIns.cancel(id);
        const account = free(id);
        // From here on nothing can start on it.
        update(id, { status: 'signed_out' });
        try {
          await queue.run(id, () => logins.discard(account));
        } catch (error) {
          if (error instanceof OrcError && error.code === 'busy') {
            update(id, { status: account.status });
            throw error;
          }
          log('error', 'The folder of an account could not be deleted', { accountId: id, ...describeError(error) });
          throw new OrcError('unavailable', 'The account was signed out, but its folder could not be deleted. Another program may still use it. Try again in a moment');
        }
        store.tx(w => removeRow(w, id, clock()));
        return { ok: true };
      },
      refreshAccount: async ({ params: { id } }) => {
        const { checkedAt } = free(id);
        try {
          const isComplete = await checks.check(id);
          // A turn was quicker. When it left time for the login at least, that is worth showing.
          if (!isComplete && view(id).checkedAt === checkedAt) throw new OrcError('busy', 'The account is in use. Try again in a moment');
        } finally {
          // Not before: a turn that starts at once would keep the check from happening.
          if (store.read.account(id)?.removedAt === null) liftBlocks([id]);
        }
        return view(id);
      },
      startSignIn: async ({ params: { id }, body: { method } }) => ({ url: await signIns.start(id, method) }),
      cancelSignIn: async ({ params: { id } }) => {
        needAccount(store.read, id);
        await signIns.cancel(id);
        return { ok: true };
      },
      setApiKey: async ({ params: { id }, body: { apiKey } }) => {
        const account = free(id);
        if (account.auth !== 'api_key') throw new OrcError('invalid', 'This account signs in with a subscription');
        const adapter = providers[account.provider];
        await queue.run(id, async () => {
          let identity;
          try {
            await adapter.signInWithKey(forProvider(account), apiKey);
            identity = await adapter.whoAmI(forProvider(account));
          } catch (error) {
            throw withoutKey(error, apiKey);
          }
          if (!identity) throw new OrcError('unavailable', 'The provider does not know this key');
          const found = identity;
          const duplicateOf = store.tx(w => {
            const other = adoptLogin(w, id, found, clock());
            if (other !== null) return other;
            w.clearStartFailures(id);
            emitAccount(w, id, clock());
            return null;
          });
          if (duplicateOf === null) return;
          await logins.refuseDuplicate(account);
          throw new OrcError('conflict', `"${store.read.account(duplicateOf)?.alias}" already uses this key`);
        });
        checks.signedIn(id);
        return view(id);
      },
      setUpSandbox: async ({ params: { id }, body: { mode } }) => {
        const account = free(id);
        const { state, note } = await queue.run(id, () => providers[account.provider].setUpSandbox(forProvider(account), mode));
        store.tx(w => {
          w.updateAccount(id, { sandbox: state, sandboxNote: note });
          // Work that failed for want of a sandbox can go on.
          if (state === 'ready') w.clearStartFailures(id);
          emitAccount(w, id, clock());
        });
        return view(id);
      },
    },
    programsChanged: names => {
      const ids = store.read
        .accounts()
        .filter(({ provider }) => names.includes(provider) || names.includes('git'))
        .map(({ id }) => id);
      liftBlocks(ids);
      checks.forget(ids);
    },
    hold: async (id, work) => {
      held.set(id, (held.get(id) ?? 0) + 1);
      try {
        return await queue.run(id, work);
      } finally {
        const left = held.get(id)! - 1;
        if (left > 0) held.set(id, left);
        else held.delete(id);
      }
    },
    isInUse: id => isInUse(store.read, id) || queue.isBusy(id) || store.read.account(id)?.status === 'signing_in',
    start: checks.start,
    stop: async () => {
      checks.stop();
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>(done => (timer = setTimeout(done, STOP_GRACE_MS)));
      const ended = signIns
        .cancelAll()
        .then(() => Promise.all(Object.values(providers).map(provider => provider.dispose())))
        .then(() => queue.idle());
      await Promise.race([ended, late]);
      clearTimeout(timer);
    },
  };
};
