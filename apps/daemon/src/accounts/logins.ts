import { DIRECT_ROLE, OrcError, type AccountRecord, type Id, type Identity, type Ms, type ProviderAdapter, type ProviderId, type Writer } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitAccount, emitQuota, emitRoles, need } from '../emit.ts';
import { describeError } from '../log.ts';
import { forProvider } from './records.ts';

export type Providers = Record<ProviderId, ProviderAdapter>;

/**
 * Stores who is signed in, inside the caller's transaction. Returns the account that already has
 * this login, and then nothing was stored: two accounts with one login would use up one quota twice.
 */
export const adoptLogin = (w: Writer, accountId: Id, { label, plan, expiresAt }: Identity, at: Ms): Id | null => {
  const account = need(w.account(accountId), 'account');
  const other = w.accountByIdentity(account.provider, account.auth, label);
  if (other && other.id !== accountId) return other.id;

  const isAnother = account.identity !== null && account.identity !== label;
  w.updateAccount(accountId, {
    // Programs also name a login that has run out.
    status: expiresAt !== null && expiresAt <= at ? 'expired' : 'ready',
    identity: label,
    plan,
    loginExpiresAt: expiresAt,
    checkedAt: at,
    ...(isAnother && { limitedUntil: null, limitStrikes: 0 }),
  });
  if (isAnother) {
    // What the earlier login had used up says nothing about this one. A window that ended now counts for nobody.
    w.saveQuota(accountId, w.quotaReadings(accountId).map(reading => ({ ...reading, usedPct: 0, resetsAt: at, observedAt: at })));
    emitQuota(w, accountId, at);
  }
  return null;
};

/** Takes the account out of the app. Its row stays for old sessions. */
export const removeRow = (w: Writer, accountId: Id, at: Ms): void => {
  const users = w.projects().filter(({ id }) => [...w.roles(id), w.role(id, DIRECT_ROLE)].some(role => role?.bindings.some(binding => binding.accountId === accountId)));
  w.removeAccount(accountId, at);
  w.emit({ type: 'account.removed', payload: { accountId }, projectId: null, at });
  for (const { id } of users) emitRoles(w, id, at);
};

export const createLogins = ({ store, platform, clock, log }: Core, providers: Providers, accountsDir: string) => {
  /** The login in the folder is no longer wanted, whether the provider can be told or not. */
  const signOut = async (account: AccountRecord): Promise<void> => {
    try {
      await providers[account.provider].signOut(forProvider(account));
    } catch (error) {
      if (error instanceof OrcError && error.code === 'busy') throw error;
      log('warn', 'A provider could not sign an account out', { accountId: account.id, ...describeError(error) });
    }
  };

  return {
    signOut,
    /** Signs out and deletes everything the provider keeps for this account. */
    discard: async (account: AccountRecord): Promise<void> => {
      await signOut(account);
      // Its program holds files in the folder open.
      await providers[account.provider].dispose(account.id);
      await platform.removeDir(account.homeDir, accountsDir);
    },
    /** For a login that another account already has, when this account was in use before and has to stay. */
    refuseDuplicate: async (account: AccountRecord): Promise<void> => {
      await signOut(account);
      store.tx(w => {
        w.updateAccount(account.id, { status: 'signed_out', checkedAt: clock() });
        emitAccount(w, account.id, clock());
      });
    },
  };
};
export type Logins = ReturnType<typeof createLogins>;
