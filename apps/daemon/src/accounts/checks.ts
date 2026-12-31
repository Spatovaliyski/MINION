import { isDeepStrictEqual } from 'node:util';
import { ACCOUNT_CHECK_MS, OrcError, QUOTA_REFRESH_MS, type AccountRecord, type Id, type Ms } from '@orc/contracts';
import type { Core } from '../core.ts';
import { emitAccount, emitQuota, need } from '../emit.ts';
import { describeError } from '../log.ts';
import { adoptLogin, type Logins, type Providers } from './logins.ts';
import type { AccountQueue } from './queue.ts';
import { forProvider, isInUse } from './records.ts';

const LOOK_EVERY_MS = 30_000;
/** After its last turn, an account counts as in use for this long. The next message often comes soon. */
const RECENT_USE_MS = 30 * 60_000;
const MAX_BACKOFF_MS = 2 * 3_600_000;

export type CheckStep = 'login' | 'sandbox' | 'quota' | 'models';
/** The models last, so that nothing has to wait for them. */
const ALL_STEPS: readonly CheckStep[] = ['login', 'sandbox', 'quota', 'models'];
const AFTER_SIGN_IN = ALL_STEPS.filter(step => step !== 'login');

const backoffAfter = (failures: number): Ms => Math.min(QUOTA_REFRESH_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);

/** In memory only, so the first look after a start checks every account. */
interface Memory {
  /** When all steps last came to an end. */
  fullAt: Ms | null;
  quotaAt: Ms;
  usedAt: Ms;
  failures: number;
  notBefore: Ms;
  /** Counted apart, because work goes on without a new list. `isKnown`: asked since the start or the last sign-in. */
  models: { isKnown: boolean; failures: number; notBefore: Ms };
}

const UNKNOWN_MODELS: Memory['models'] = { isKnown: false, failures: 0, notBefore: 0 };

export interface Checks {
  /**
   * Asks the provider now, or as soon as an earlier question is answered. Stops half way when a
   * turn starts on the account and returns false. A step that throws changes nothing.
   */
  check(accountId: Id, steps?: readonly CheckStep[]): Promise<boolean>;
  /** Like `check`, for when nobody waits for the answer: a failure is logged and tried again later. */
  soon(accountId: Id, steps?: readonly CheckStep[]): void;
  /** The login is new and stored already. The rest takes longer, and nobody has to wait for it. */
  signedIn(accountId: Id): void;
  /** What is known about these accounts may be wrong now. */
  forget(accountIds: readonly Id[]): void;
  start(): void;
  stop(): void;
}

export interface CheckParts {
  core: Core;
  providers: Providers;
  queue: AccountQueue;
  logins: Logins;
  /** For tests. */
  lookEveryMs?: Ms;
}

/**
 * Keeps login, sandbox, quota and models of every account up to date. Never while a turn runs on it:
 * a second program that renews the same login could sign it out, and the turn reports its usage
 * itself. Only the models are asked for even then, or an account that is always in use might never
 * have any. An adapter that can't answer beside a turn says `busy` and starts nothing.
 */
export const createChecks = ({ core, providers, queue, logins, lookEveryMs = LOOK_EVERY_MS }: CheckParts): Checks => {
  const { store, clock, log } = core;
  const memories = new Map<Id, Memory>();
  let timer: NodeJS.Timeout | undefined;
  let unsubscribe = () => {};
  let isStopped = false;

  const memoryOf = (id: Id): Memory => {
    let memory = memories.get(id);
    if (!memory) memories.set(id, (memory = { fullAt: null, quotaAt: 0, usedAt: 0, failures: 0, notBefore: 0, models: UNKNOWN_MODELS }));
    return memory;
  };
  /** Null when an answer about this account has nowhere to go any more. */
  const present = (id: Id): AccountRecord | null => {
    const account = isStopped ? null : store.read.account(id);
    return account && account.removedAt === null && account.status !== 'signing_in' ? account : null;
  };

  const loseLogin = (id: Id): void =>
    store.tx(w => {
      const { status } = need(w.account(id), 'account');
      w.updateAccount(id, { status: status === 'ready' ? 'expired' : status, checkedAt: clock() });
      emitAccount(w, id, clock());
    });

  const askLogin = async (account: AccountRecord): Promise<void> => {
    const { id } = account;
    const identity = await providers[account.provider].whoAmI(forProvider(account));
    if (!present(id)) return;
    if (!identity) return loseLogin(id);
    const duplicateOf = store.tx(w => {
      const other = adoptLogin(w, id, identity, clock());
      if (other === null) emitAccount(w, id, clock());
      return other;
    });
    if (duplicateOf === null) return;
    // Somebody signed in with the provider's program instead of the app.
    await logins.refuseDuplicate(account);
    throw new OrcError('conflict', `This login already belongs to "${store.read.account(duplicateOf)?.alias}", so it was signed out here`);
  };

  const askSandbox = async (account: AccountRecord): Promise<void> => {
    const { state, note } = await providers[account.provider].sandbox(forProvider(account));
    const now = present(account.id);
    if (!now || (now.sandbox === state && now.sandboxNote === note)) return;
    store.tx(w => {
      w.updateAccount(account.id, { sandbox: state, sandboxNote: note });
      emitAccount(w, account.id, clock());
    });
  };

  const askQuota = async (account: AccountRecord): Promise<void> => {
    // A key has a budget, which is counted here, and nothing to ask for.
    if (account.status !== 'ready' || account.auth !== 'subscription') return;
    let windows;
    try {
      windows = await providers[account.provider].readQuota(forProvider(account));
    } catch (error) {
      // Codex notices a login that was ended elsewhere only here.
      if (!(error instanceof OrcError && error.code === 'unauthorized')) throw error;
      if (present(account.id)) loseLogin(account.id);
      return;
    }
    if (!present(account.id)) return;
    store.tx(w => {
      const at = clock();
      w.saveQuota(account.id, windows.map(window => ({ ...window, observedAt: at, source: 'check' })));
      emitQuota(w, account.id, at);
    });
    memoryOf(account.id).quotaAt = clock();
  };

  /** Throws only `busy`. After any other failure the list from before stays, and only the log is told. */
  const askModels = async (account: AccountRecord): Promise<void> => {
    const { id } = account;
    if (account.status !== 'ready') return;
    try {
      const models = await providers[account.provider].listModels(forProvider(account));
      const now = present(id);
      // Without a login, a provider lists what anybody could choose.
      if (now?.status !== 'ready') return;
      if (!isDeepStrictEqual(models, now.models)) {
        store.tx(w => {
          w.updateAccount(id, { models });
          emitAccount(w, id, clock());
        });
      }
      memoryOf(id).models = { ...UNKNOWN_MODELS, isKnown: true };
    } catch (error) {
      if (error instanceof OrcError && error.code === 'busy') throw error;
      if (!present(id)) return;
      const memory = memoryOf(id);
      const failures = memory.models.failures + 1;
      memory.models = { ...memory.models, failures, notBefore: clock() + backoffAfter(failures) };
      log('warn', 'The models of an account could not be listed', { accountId: id, ...describeError(error) });
    }
  };

  const ask: Record<CheckStep, (account: AccountRecord) => Promise<void>> = { login: askLogin, sandbox: askSandbox, quota: askQuota, models: askModels };

  const check: Checks['check'] = (id, steps = ALL_STEPS) =>
    queue.run(id, async () => {
      const problems: unknown[] = [];
      let isCut = false;
      for (const step of steps) {
        const account = present(id);
        if (!account) return false;
        if (step !== 'models' && isInUse(store.read, id)) {
          isCut = true;
          continue;
        }
        try {
          await ask[step](account);
        } catch (error) {
          // A turn was quicker. Its end is the time to ask again.
          if (error instanceof OrcError && error.code === 'busy') return false;
          problems.push(error);
          // The others would only fail for the same reason.
          if (step === 'login') break;
        }
      }
      if (isCut) return false;
      if (problems.length > 0) throw problems[0];
      // They say nothing about what else is due, or about why something else failed.
      if (steps.every(step => step === 'models')) return true;
      const memory = memoryOf(id);
      // Without the login: the caller has just asked for it.
      if (steps.includes('sandbox')) memory.fullAt = clock();
      Object.assign(memory, { failures: 0, notBefore: 0 });
      return true;
    });

  const soon: Checks['soon'] = (id, steps) => {
    check(id, steps).catch((error: unknown) => {
      if (isStopped) return;
      const memory = memoryOf(id);
      memory.failures += 1;
      memory.notBefore = clock() + backoffAfter(memory.failures);
      log('warn', 'An account could not be checked', { accountId: id, ...describeError(error) });
    });
  };

  /** Null when nothing has to be asked now. */
  const dueSteps = (account: AccountRecord, now: Ms): readonly CheckStep[] | null => {
    const { fullAt, quotaAt, usedAt, notBefore } = memoryOf(account.id);
    // Without a login there never was anything to lose.
    if (now < notBefore || (account.identity === null && account.status !== 'ready')) return null;
    const ranOut = account.status === 'ready' && account.loginExpiresAt !== null && account.loginExpiresAt <= now;
    if (fullAt === null || now - fullAt >= ACCOUNT_CHECK_MS || (ranOut && fullAt < (account.loginExpiresAt ?? 0))) return ALL_STEPS;
    if (account.status !== 'ready' || account.auth !== 'subscription' || now - usedAt > RECENT_USE_MS) return null;
    // What turns reported counts as well.
    const seenAt = Math.max(quotaAt, ...store.read.quotaReadings(account.id).map(reading => reading.observedAt));
    return now - seenAt >= QUOTA_REFRESH_MS ? ['quota'] : null;
  };

  const needsModels = ({ id, status }: AccountRecord, now: Ms): boolean => {
    const { isKnown, notBefore } = memoryOf(id).models;
    return status === 'ready' && !isKnown && now >= notBefore;
  };

  const look = (): void => {
    try {
      const now = clock();
      for (const account of store.read.accounts()) {
        if (account.status === 'signing_in' || queue.isBusy(account.id)) continue;
        const steps = isInUse(store.read, account.id) ? null : dueSteps(account, now);
        if (steps) soon(account.id, steps);
        else if (needsModels(account, now)) soon(account.id, ['models']);
      }
    } catch (error) {
      log('error', 'Looking for accounts to check failed', describeError(error));
    }
  };

  return {
    check,
    soon,
    signedIn: id => {
      memoryOf(id).models = UNKNOWN_MODELS;
      soon(id, AFTER_SIGN_IN);
    },
    forget: accountIds => {
      for (const id of accountIds) Object.assign(memoryOf(id), { fullAt: null, failures: 0, notBefore: 0, models: UNKNOWN_MODELS });
      look();
    },
    start: () => {
      unsubscribe = store.subscribe(events => {
        for (const event of events) {
          if (event.type === 'turn.ended') {
            const account = store.read.account(store.read.session(event.payload.sessionId)?.accountId ?? '');
            if (!account || account.removedAt !== null) continue;
            memoryOf(account.id).usedAt = clock();
            // At once: on an account that is always in use, this may be the only moment without a turn.
            if (needsModels(account, clock()) && !queue.isBusy(account.id)) soon(account.id, ['models']);
          } else if (event.type === 'account.removed') memories.delete(event.payload.accountId);
        }
      });
      look();
      timer = setInterval(look, lookEveryMs);
      timer.unref();
    },
    stop: () => {
      isStopped = true;
      unsubscribe();
      clearInterval(timer);
    },
  };
};
