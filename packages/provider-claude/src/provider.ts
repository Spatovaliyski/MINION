import { setTimeout as sleep } from 'node:timers/promises';
import type { Query } from '@anthropic-ai/claude-agent-sdk';
import {
  OrcError,
  type CreateProvider,
  type Identity,
  type Ms,
  type ProviderAccount,
  type ProviderDeps,
  type QuotaWindow,
  type SandboxCheck,
  type SignIn,
  type SignInMethod,
} from '@orc/contracts';
import { deleteKey, isExpectedLogin, keyIdentity, labelOf, parseAuthStatus, readKey, saveKey, type AuthStatus } from './account.ts';
import { Checks } from './checks.ts';
import { claudeEnv, makeTempDir, tempDirOf } from './env.ts';
import { readModels } from './models.ts';
import { createProgramLookup } from './program.ts';
import { KnownQuota, readUsage, UNKNOWN_WINDOWS, type UsageReading } from './quota.ts';
import { openStatusSession } from './session.ts';
import { createChild, endTree } from './spawn.ts';
import { DEFAULT_TIMING, runTurn, type Timing } from './turn.ts';

/** `--claudeai` is the plan login. The Console login is stored outside the account's folder, so it is never offered. */
const LOGIN = ['auth', 'login', '--claudeai'];
const STATUS_TIMEOUT_MS = 60_000;
const CONFIRM_AFTER_MS = 1000;

export interface ClaudeOptions {
  /** Whether Claude Code can sandbox commands on this system: true on macOS, false on native Windows. */
  commandSandbox: boolean;
  /**
   * Off for copies that are given to other people, until Anthropic has confirmed that they may
   * use their plan through this app. API keys always work. Default true.
   */
  allowClaudePlanLogin?: boolean;
  /** For tests. */
  timing?: Partial<Timing & { questionMs: Ms; signInMs: Ms; signInPollMs: Ms; confirmMs: Ms }>;
}

export const createClaudeProvider =
  (options: ClaudeOptions): CreateProvider =>
  (deps: ProviderDeps) => {
    const { platform, scratchDir, checkCommand, isHarmless, log } = deps;
    const timing = { ...DEFAULT_TIMING, questionMs: 60_000, signInMs: 10 * 60_000, signInPollMs: 3000, confirmMs: CONFIRM_AFTER_MS, ...options.timing };
    const planLogin = options.allowClaudePlanLogin ?? true;
    // Where there is a sandbox, a write turn doesn't start without it (`failIfUnavailable`).
    const sandbox: SandboxCheck = options.commandSandbox
      ? { state: 'ready', note: null }
      : { state: 'not_applicable', note: 'Claude Code has no sandbox for commands on this system. It asks before it runs one.' };
    const findProgram = createProgramLookup(deps);
    const knownQuota = new KnownQuota();
    /** By account and model, see `Translator`. */
    const windows = new Map<string, number>();

    const accounts = new Map<string, Checks>();
    const checksOf = ({ id }: ProviderAccount): Checks => {
      let checks = accounts.get(id);
      if (!checks) accounts.set(id, (checks = new Checks()));
      return checks;
    };

    const active = new Set<{ accountId: string; stop: () => Promise<void> }>();
    const register = (accountId: string, stop: () => Promise<void>) => {
      const entry = { accountId, stop };
      active.add(entry);
      return () => void active.delete(entry);
    };

    const loadKey = async (account: ProviderAccount): Promise<string | null> => {
      if (account.auth !== 'api_key') return null;
      const key = await readKey(account);
      if (!key) throw new OrcError('unauthorized', 'This account has no API key. Add one in the settings.');
      return key;
    };

    const envFor = async (account: ProviderAccount, apiKey: string | null, base = platform.minimalEnv(), lentCwd?: string): Promise<Record<string, string>> =>
      claudeEnv(base, account, apiKey, await makeTempDir(scratchDir, account, lentCwd));

    const authStatus = async (account: ProviderAccount): Promise<AuthStatus> => {
      const { path } = await findProgram();
      const env = await envFor(account, await loadKey(account));
      const result = await platform.exec(path, ['auth', 'status', '--json'], { cwd: scratchDir, env, timeoutMs: STATUS_TIMEOUT_MS });
      const status = result.timedOut || result.error !== undefined ? null : parseAuthStatus(result.stdout);
      if (!status) {
        log('warn', 'Could not read the sign-in status of a Claude account', { accountId: account.id, code: result.code, timedOut: result.timedOut });
        throw new OrcError('unavailable', 'Claude Code did not say whether this account is signed in.');
      }
      return status;
    };

    /**
     * A login that is just being renewed can look like none for a moment, and the owner would be sent
     * to sign in again for nothing. So "signed out" has to be said twice.
     */
    const confirmedStatus = async (account: ProviderAccount): Promise<AuthStatus> => {
      const status = await authStatus(account);
      if (status.loggedIn) return status;
      await sleep(timing.confirmMs);
      return authStatus(account);
    };

    const usageOf = async (session: Query): Promise<UsageReading> => {
      const usage: unknown = session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
      return typeof usage === 'function' ? readUsage(await usage.call(session, { skipBehaviors: true })) : { kind: 'changed' };
    };

    /** Asks a Claude Code that gets no prompt. Its own time limit, because the SDK has none. */
    const ask = async <T>(account: ProviderAccount, question: (session: Query) => Promise<T>): Promise<T> => {
      const { path } = await findProgram();
      const env = await envFor(account, await loadKey(account));
      const child = createChild(deps, path, scratchDir, { kind: 'claude', accountId: account.id });
      const { session, close } = openStatusSession({ exe: path, env, child }, scratchDir);
      let fail = (_error: Error) => {};
      const stopped = new Promise<never>((_resolve, reject) => (fail = reject));
      const unregister = register(account.id, async () => {
        fail(new OrcError('unavailable', 'The check was stopped.'));
        await child.kill();
      });
      const timer = setTimeout(() => fail(new OrcError('unavailable', 'Claude Code did not answer in time.')), timing.questionMs);
      try {
        return await Promise.race([question(session), stopped]);
      } catch (error) {
        if (error instanceof OrcError) throw error;
        log('warn', 'A question to Claude Code failed', { accountId: account.id, error: String(error) });
        throw new OrcError('unavailable', 'Claude Code could not answer a question about this account.');
      } finally {
        clearTimeout(timer);
        close();
        await child.kill();
        unregister();
      }
    };

    const signInHere = async (account: ProviderAccount, exe: string, env: Record<string, string>): Promise<SignIn> => {
      const login = platform.spawn(exe, LOGIN, { cwd: scratchDir, env, owner: { kind: 'sign_in', accountId: account.id } });
      // The output can contain the sign-in link and codes, so it is dropped, not kept waiting for a reader.
      login.onStdout(() => {});
      login.onStderr(() => {});
      let cancelled = false;
      const given = Promise.withResolvers<false>();
      const cancel = async () => {
        cancelled = true;
        await endTree(login, log);
        // Its exit may never come if it could not be ended.
        given.resolve(false);
      };
      const unregister = register(account.id, cancel);
      const timer = setTimeout(() => void cancel(), timing.signInMs);
      const finished = Promise.race([login.exit.then(({ code }) => code === 0 && !cancelled), given.promise]).finally(() => {
        clearTimeout(timer);
        unregister();
      });
      // Claude Code opens the browser itself.
      return { url: null, finished, cancel: () => void cancel() };
    };

    /** The terminal belongs to the owner, not to this app, so the only way to notice the end is to ask. */
    const signInInTerminal = async (account: ProviderAccount, exe: string, env: Record<string, string>): Promise<SignIn> => {
      const before = await authStatus(account);
      await platform.openTerminal(exe, LOGIN, { cwd: scratchDir, env });
      const over = new AbortController();
      const cancel = async () => over.abort();
      const unregister = register(account.id, cancel);
      const timer = setTimeout(() => over.abort(), timing.signInMs);

      const poll = async (): Promise<boolean> => {
        while (true) {
          await new Promise<void>(resolve => {
            const next = setTimeout(resolve, timing.signInPollMs);
            over.signal.addEventListener('abort', () => (clearTimeout(next), resolve()), { once: true });
          });
          if (over.signal.aborted) return false;
          const now = await authStatus(account).catch(() => null);
          // An expired login still counts as one, so signing in again must have changed something.
          const isNew = !before.loggedIn || now?.expiresAt !== before.expiresAt || now?.email !== before.email;
          if (now && isExpectedLogin(now, account) && isNew) return !over.signal.aborted;
        }
      };
      const finished = poll().finally(() => {
        clearTimeout(timer);
        unregister();
      });
      return { url: null, finished, cancel: () => void cancel() };
    };

    const identify = async (account: ProviderAccount): Promise<Identity | null> => {
      const key = account.auth === 'api_key' ? await readKey(account) : null;
      if (account.auth === 'api_key' && !key) return null;

      const status = await confirmedStatus(account);
      if (!status.loggedIn) return null;
      if (!isExpectedLogin(status, account)) {
        log('warn', 'A Claude account is signed in in an unexpected way', { accountId: account.id, method: status.method, provider: status.provider });
        return null;
      }
      // Whether Anthropic accepts the key only shows in the first turn.
      if (key) return keyIdentity(key);

      let { email, organization, plan } = status;
      if (!email) {
        const info = await ask(account, session => session.accountInfo());
        email = info.email ?? null;
        organization ??= info.organization ?? null;
        plan ??= info.subscriptionType ?? null;
      }
      if (!email) throw new OrcError('unavailable', 'Claude Code did not say which account is signed in.');
      return { label: labelOf(email, organization), plan, expiresAt: status.expiresAt };
    };

    return {
      provider: 'claude',

      async startSignIn(account: ProviderAccount, method: SignInMethod): Promise<SignIn> {
        if (account.auth !== 'subscription') throw new OrcError('invalid', 'This account uses an API key.');
        if (!planLogin) throw new OrcError('rule_broken', 'This copy of the app uses Claude through an API key only.');
        return checksOf(account).signIn(async () => {
          const { path } = await findProgram();
          await platform.privateDir(account.homeDir);
          knownQuota.forget(account.id);
          const env = await envFor(account, null);
          return method === 'terminal' ? signInInTerminal(account, path, env) : signInHere(account, path, env);
        });
      },

      async signInWithKey(account, apiKey) {
        if (account.auth !== 'api_key') throw new OrcError('invalid', 'This account uses a Claude plan, not an API key.');
        await checksOf(account).run(async () => {
          await platform.privateDir(account.homeDir);
          await saveKey(account, apiKey);
        });
      },

      async signOut(account) {
        await checksOf(account).run(async () => {
          if (account.auth === 'api_key') return deleteKey(account);
          knownQuota.forget(account.id);
          const { path } = await findProgram();
          const env = await envFor(account, null);
          await platform.exec(path, ['auth', 'logout'], { cwd: scratchDir, env, timeoutMs: STATUS_TIMEOUT_MS });
          // The status decides, not the exit code: signing out twice is fine, a login that is still there isn't.
          if ((await authStatus(account)).loggedIn) throw new OrcError('unavailable', 'Claude Code could not sign this account out.');
        });
      },

      whoAmI: account => checksOf(account).run(() => identify(account)),

      sandbox: async () => sandbox,
      // Nothing to set up: Claude Code either brings a sandbox or has none on this system.
      setUpSandbox: async () => sandbox,

      async *run(request, approve) {
        const running = checksOf(request.account).startTurn();
        const lentCwd = request.isLent ? request.cwd : undefined;
        const turn = runTurn(
          {
            platform,
            log,
            timing,
            commandSandbox: options.commandSandbox,
            windows,
            dataDir: platform.dataDir(),
            tempDir: tempDirOf(scratchDir, request.account, lentCwd),
            checkCommand,
            isHarmless,
            prepare: async ({ account, env }) => {
              await running.ready;
              const [{ path }, apiKey] = await Promise.all([findProgram(), loadKey(account)]);
              return { exe: path, env: await envFor(account, apiKey, env, lentCwd), apiKey };
            },
            mergeQuota: window => knownQuota.merge(request.account.id, window, Date.now()),
            readUsage: async session => {
              if (request.account.auth === 'api_key') return null;
              const reading = await usageOf(session);
              return reading.kind === 'windows' ? reading.windows.map(window => knownQuota.merge(request.account.id, window, Date.now())) : null;
            },
            register: stop => register(request.account.id, stop),
          },
          request,
          approve,
        );
        try {
          for await (const event of turn) {
            // Claude Code has ended by now, and whoever reads this may want to check the account at once.
            if (event.type === 'done') running.end();
            yield event;
          }
        } finally {
          running.end();
        }
      },

      async readQuota(account): Promise<QuotaWindow[]> {
        // Plan limits don't apply to API keys.
        if (account.auth === 'api_key') return [];
        const reading = await checksOf(account).run(() => ask(account, usageOf));
        if (reading.kind === 'unavailable') throw new OrcError('unavailable', 'Claude did not report the usage of this account.');
        if (reading.kind === 'changed') {
          log('warn', 'The usage report of Claude Code has an unknown format', { accountId: account.id });
          return UNKNOWN_WINDOWS.map(window => ({ ...window }));
        }
        return reading.windows.map(window => knownQuota.merge(account.id, window, Date.now()));
      },

      async listModels(account) {
        const models = readModels(await checksOf(account).run(() => ask(account, session => session.supportedModels())));
        if (models) return models;
        log('warn', 'The model list of Claude Code has an unknown format', { accountId: account.id });
        throw new OrcError('unavailable', 'Claude Code did not say which models this account has.');
      },

      async dispose(accountId) {
        for (const [id, checks] of accounts) if (accountId === undefined || id === accountId) checks.dropWaiting();
        await Promise.all([...active].filter(entry => accountId === undefined || entry.accountId === accountId).map(entry => entry.stop()));
      },
    };
  };
