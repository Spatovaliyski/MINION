import { OrcError, type ProviderDeps, type SignIn } from '@orc/contracts';
import type { CodexAccount } from './account.ts';
import { requireVersion } from './config.ts';
import { record, text } from './protocol.ts';
import type { AppServer } from './server.ts';
import { NOT_YET, unlessAborted, within } from './wait.ts';

const SIGN_IN_PAGE = 'https://auth.openai.com';
/** After this nobody is going to finish it, and the sign-in still blocks the port Codex uses. */
const SIGN_IN_DEADLINE_MS = 15 * 60_000;
const STATUS_POLL_MS = 3_000;

/** A login in the system keyring could be shared by two accounts without anyone noticing. */
export const requireFileStore = async (server: AppServer): Promise<void> => {
  const { config } = record(await server.rpc.call('config/read', { includeLayers: false }));
  if (record(config).cli_auth_credentials_store !== 'file') {
    throw new OrcError('conflict', 'This account folder does not keep its login in a file. Set cli_auth_credentials_store = "file" in its config.toml');
  }
};

export const signInWithBrowser = async (codex: CodexAccount): Promise<SignIn> => {
  const lease = await codex.lease();
  const { server } = lease;
  const { promise: finished, resolve } = Promise.withResolvers<boolean>();
  // The browser can be faster than the answer that tells us the id.
  const results = new Map<string, boolean>();
  let loginId: string | null = null;
  const off = server.on('account/login/completed', params => {
    const id = text(params.loginId);
    if (id !== null) results.set(id, params.success === true);
    if (id !== null && id === loginId) resolve(params.success === true);
  });
  const cancel = () => {
    if (loginId !== null) server.rpc.call('account/login/cancel', { loginId }).catch(() => {});
    resolve(false);
  };
  const deadline = setTimeout(cancel, SIGN_IN_DEADLINE_MS);
  void server.rpc.closed.then(() => resolve(false));

  const done = finished.then(async ok => {
    clearTimeout(deadline);
    off();
    if (ok) codex.limits.clear();
    await lease.release();
    return ok;
  });

  try {
    await requireFileStore(server);
    const started = record(await server.rpc.call('account/login/start', { type: 'chatgpt' }));
    loginId = text(started.loginId);
    const url = URL.parse(text(started.authUrl) ?? '');
    // The app opens this address, so it must not be able to lead anywhere else.
    if (loginId === null || url?.origin !== SIGN_IN_PAGE) throw new OrcError('unavailable', 'Codex gave an unexpected sign-in address');
    const early = results.get(loginId);
    if (early !== undefined) resolve(early);
    return { url: url.href, finished: done, cancel };
  } catch (error) {
    cancel();
    await done;
    throw error;
  }
};

/**
 * `codex login` in a window of its own. It can't tell us when it is done, so this asks Codex
 * for the login status, which would already say yes for the old login. That is why the
 * account is signed out first.
 */
export const signInWithTerminal = async (deps: ProviderDeps, codex: CodexAccount): Promise<SignIn> => {
  await codex.use(async server => {
    await requireFileStore(server);
    await server.rpc.call('account/logout');
  });
  codex.limits.clear();
  // Two programs must not use one login.
  await codex.stop('Codex was ended for a new sign-in.');
  const program = await deps.program();
  requireVersion(program);
  const env = deps.platform.minimalEnv({ CODEX_HOME: codex.account.homeDir });
  const options = { cwd: deps.scratchDir, env };
  await deps.platform.openTerminal(program.path, ['login'], options);

  const cancelled = new AbortController();
  const signal = AbortSignal.any([cancelled.signal, codex.disposed]);
  const poll = async (): Promise<boolean> => {
    while (!signal.aborted) {
      await unlessAborted(within(new Promise(() => {}), STATUS_POLL_MS), signal);
      if (signal.aborted) return false;
      const { code } = await deps.platform.exec(program.path, ['login', 'status'], { ...options, timeoutMs: 15_000, signal });
      if (code === 0 && !signal.aborted) return true;
    }
    return false;
  };
  const finished = within(poll(), SIGN_IN_DEADLINE_MS).then(
    result => {
      cancelled.abort();
      return result !== NOT_YET && result;
    },
    () => false,
  );
  return { url: null, finished, cancel: () => cancelled.abort() };
};
