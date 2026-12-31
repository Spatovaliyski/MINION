import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { APP_SLUG, OrcError, type CreateProvider, type Id, type Identity, type ProviderAccount } from '@orc/contracts';
import { CodexAccount } from './account.ts';
import { askModels } from './models.ts';
import { readAccount, record } from './protocol.ts';
import { RpcError } from './rpc.ts';
import { requireFileStore, signInWithBrowser, signInWithTerminal } from './sign-in.ts';
import { runTurn } from './turn.ts';
import { NOT_YET, within } from './wait.ts';

/** The owner may take a while to answer the administrator prompt. */
const SANDBOX_SETUP_DEADLINE_MS = 10 * 60_000;

/** Codex doesn't say which API key it uses, so two keys would look the same on the account cards. */
const KEY_LABEL_FILE = `${APP_SLUG}-key-label.txt`;

export const createCodexProvider: CreateProvider = deps => {
  const accounts = new Map<Id, CodexAccount>();

  const of = (account: ProviderAccount): CodexAccount => {
    if (account.provider !== 'codex') throw new OrcError('invalid', 'This is not a Codex account');
    let codex = accounts.get(account.id);
    if (!codex) accounts.set(account.id, (codex = new CodexAccount(deps, account)));
    return codex;
  };
  const requireAuth = ({ auth }: ProviderAccount, needed: ProviderAccount['auth']) => {
    if (auth !== needed) throw new OrcError('invalid', needed === 'subscription' ? 'This account uses an API key' : 'This account uses a subscription');
  };
  const keyLabelPath = (account: ProviderAccount) => join(account.homeDir, KEY_LABEL_FILE);

  /** The setup has to end before the process that runs it may be replaced. */
  const setUpElevated = (codex: CodexAccount) =>
    codex.use(async server => {
      const { promise, resolve } = Promise.withResolvers<string | null>();
      const off = server.on('windowsSandbox/setupCompleted', params => {
        if (params.mode === 'elevated') resolve(params.success === true ? null : typeof params.error === 'string' ? params.error : 'no reason given');
      });
      void server.rpc.closed.then(resolve);
      try {
        const { started } = record(await server.rpc.call('windowsSandbox/setupStart', { mode: 'elevated', cwd: deps.scratchDir }));
        if (started !== true) throw new OrcError('unavailable', 'Codex did not start the sandbox setup');
        const problem = await within(promise, SANDBOX_SETUP_DEADLINE_MS);
        if (problem === NOT_YET) throw new OrcError('unavailable', 'The sandbox setup did not finish in time');
        if (problem !== null) throw new OrcError('unavailable', `The sandbox setup failed: ${problem}`);
      } finally {
        off();
      }
    });

  return {
    provider: 'codex',

    async startSignIn(account, method) {
      requireAuth(account, 'subscription');
      const codex = of(account);
      return codex.checks.signIn(() => (method === 'browser' ? signInWithBrowser(codex) : signInWithTerminal(deps, codex)));
    },

    async signInWithKey(account, apiKey) {
      requireAuth(account, 'api_key');
      const codex = of(account);
      await codex.checks.runAlone(async () => {
        await codex.use(async server => {
          await requireFileStore(server);
          try {
            await server.rpc.call('account/login/start', { type: 'apiKey', apiKey });
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new OrcError('unavailable', `Codex did not accept the API key: ${reason.replaceAll(apiKey, '[hidden]')}`);
          }
        });
        await writeFile(keyLabelPath(account), `API key ending in ${apiKey.slice(-4)}`);
      });
    },

    async signOut(account) {
      const codex = of(account);
      await codex.checks.runAlone(async () => {
        await codex.use(server => server.rpc.call('account/logout'));
        codex.limits.clear();
        await rm(keyLabelPath(account), { force: true });
      });
    },

    async whoAmI(account): Promise<Identity | null> {
      const codex = of(account);
      const found = readAccount(await codex.checks.run(() => codex.use(server => server.rpc.call('account/read', { refreshToken: false }))));
      if (found === null) return null;
      const expected = account.auth === 'subscription' ? 'chatgpt' : 'apiKey';
      if (found.type !== expected) {
        // Someone signed in by hand in another way. Using it would break the rules for this kind of account.
        deps.log('warn', 'This Codex account is signed in with another kind of login', { accountId: account.id, found: found.type });
        return null;
      }
      if (found.type !== 'chatgpt') {
        const label = await readFile(keyLabelPath(account), 'utf8').catch(() => 'API key');
        return { label, plan: null, expiresAt: null };
      }
      const label = found.email ?? 'ChatGPT account';
      return { label: found.workspace ? `${label} (${found.workspace})` : label, plan: found.plan === 'unknown' ? null : found.plan, expiresAt: null };
    },

    async sandbox(account) {
      const codex = of(account);
      return codex.checks.run(() => codex.checkSandbox());
    },

    async setUpSandbox(account, mode) {
      const codex = of(account);
      return codex.checks.runAlone(async () => {
        codex.forgetSandbox();
        if (await codex.use(async server => server.onWindows)) {
          if (mode === 'elevated') await setUpElevated(codex);
          await codex.use(server => server.rpc.call('config/value/write', { keyPath: 'windows.sandbox', value: mode, mergeStrategy: 'upsert' }));
          // Codex reads this setting only when it starts.
          await codex.stop('Codex was started again with a new sandbox setting.');
        }
        return codex.checkSandbox();
      });
    },

    run: (request, approve) => runTurn(of(request.account), request, approve, deps.log),

    async readQuota(account) {
      // Keys have a budget instead, and Codex refuses the question.
      if (account.auth === 'api_key') return [];
      const codex = of(account);
      try {
        return await codex.checks.run(() => codex.use(server => codex.readLimits(server)));
      } catch (error) {
        if (error instanceof RpcError && /authentication required/i.test(error.message)) throw new OrcError('unauthorized', 'This Codex account is signed out');
        throw error;
      }
    },

    async listModels(account) {
      const codex = of(account);
      return codex.checks.run(() => codex.use(askModels));
    },

    async dispose(accountId) {
      // They stay in the map: a turn that starts during this has to queue behind it, not beside it.
      const ending = accountId === undefined ? [...accounts.values()] : [accounts.get(accountId)];
      await Promise.all(ending.map(codex => codex?.dispose()));
    },
  };
};
