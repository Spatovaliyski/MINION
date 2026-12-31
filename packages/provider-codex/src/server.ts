import { APP_NAME, APP_SLUG, OrcError, type Id, type Managed, type ProgramInfo, type ProviderAccount, type ProviderDeps, type QuotaWindow } from '@orc/contracts';
import { prepareHome, requireVersion } from './config.ts';
import { serverEnv } from './environment.ts';
import { readSnapshot, record, text, type InitializeParams, type Json, type RequestId } from './protocol.ts';
import type { RateLimits } from './quota.ts';
import { refuse } from './requests.ts';
import { RpcConnection } from './rpc.ts';

/** The first start after an update can be slow while the virus scanner reads the program. */
const START_TIMEOUT_MS = 30_000;
/** Codex exits within milliseconds when its input closes. */
const EXIT_GRACE_MS = 2_000;

const INITIALIZE: InitializeParams = {
  clientInfo: { name: APP_SLUG, title: APP_NAME, version: '0.1.0' },
  capabilities: {
    experimentalApi: false,
    requestAttestation: false,
    // Nobody reads these, and the second repeats the whole diff each time. Thinking and the
    // output of commands aren't read either, but they show that a long turn is alive.
    optOutNotificationMethods: ['item/fileChange/outputDelta', 'turn/diff/updated'],
  },
};

/** The turn that runs in a thread. */
export interface ThreadListener {
  notify(method: string, params: Json): void;
  request(id: RequestId, method: string, params: Json): Promise<unknown>;
  quota(windows: QuotaWindow[]): void;
  /** The process is gone. */
  closed(reason: string): void;
}

/** One running `codex app-server`, which serves every turn of one account. */
export class AppServer {
  readonly program: ProgramInfo;
  readonly env: Record<string, string>;
  readonly rpc: RpcConnection;
  /** The adapter must not ask which system this is, but Codex says it. */
  onWindows = false;
  /** Set when we ended it while it ran, so its turns were interrupted and did not crash. Readable. */
  endedBecause: string | null = null;
  /** A finished turn left a command behind, which only ending this process stops. */
  hasLeftovers = false;
  readonly #managed: Managed;
  readonly #limits: RateLimits;
  readonly #threads = new Map<string, ThreadListener>();
  readonly #listeners = new Set<{ method: string; callback: (params: Json) => void }>();
  readonly #deps: ProviderDeps;
  #stopped: Promise<void> | null = null;

  private constructor(deps: ProviderDeps, program: ProgramInfo, env: Record<string, string>, accountId: Id, limits: RateLimits) {
    this.#deps = deps;
    this.program = program;
    this.env = env;
    this.#limits = limits;
    this.#managed = deps.platform.spawn(program.path, ['app-server'], { cwd: deps.scratchDir, env, owner: { kind: 'codex', accountId } });
    this.rpc = new RpcConnection(
      this.#managed,
      {
        notify: (method, params) => this.#notified(method, params),
        request: async (id, method, params) => {
          const thread = this.#threads.get(text(params.threadId) ?? '');
          return thread ? thread.request(id, method, params) : refuse(method);
        },
      },
      deps.log,
    );
    void this.rpc.closed.then(reason => {
      for (const thread of [...this.#threads.values()]) thread.closed(reason);
    });
  }

  static async start(deps: ProviderDeps, account: ProviderAccount, limits: RateLimits): Promise<AppServer> {
    const program = await deps.program();
    requireVersion(program);
    await prepareHome(deps.platform, account.homeDir);
    const env = await serverEnv(deps, account);
    const server = new AppServer(deps, program, env, account.id, limits);
    try {
      const { platformFamily } = record(await server.rpc.call('initialize', INITIALIZE, START_TIMEOUT_MS));
      server.onWindows = platformFamily === 'windows';
      server.rpc.notify('initialized');
      return server;
    } catch (error) {
      const why = server.rpc.startupError() || (error instanceof Error ? error.message : String(error));
      await server.stop('now', why);
      throw new OrcError('unavailable', `Codex could not start: ${why}`);
    }
  }

  /** Returns the function that detaches it. */
  attach(threadId: string, listener: ThreadListener): () => void {
    this.#threads.set(threadId, listener);
    return () => {
      if (this.#threads.get(threadId) === listener) this.#threads.delete(threadId);
    };
  }

  on(method: string, callback: (params: Json) => void): () => void {
    const listener = { method, callback };
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Lets go of a thread, so that the next `thread/resume` really loads it again. For a thread
   * that is still loaded, Codex answers `thread/resume` but ignores the new sandbox, approval
   * policy, instructions and MCP token without saying so.
   */
  async unload(threadId: string): Promise<void> {
    await this.rpc.call('thread/unsubscribe', { threadId });
  }

  /** `gently` lets Codex finish writing, but could leave commands behind. `now` ends them with it. */
  stop(how: 'gently' | 'now', reason: string): Promise<void> {
    if (!this.rpc.isClosed) this.endedBecause ??= reason;
    this.#stopped ??= this.#end(how);
    return this.#stopped;
  }

  async #end(how: 'gently' | 'now'): Promise<void> {
    if (how === 'gently') {
      this.#managed.stdin.end();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.rpc.closed, new Promise(resolve => (timer = setTimeout(resolve, EXIT_GRACE_MS)))]);
      clearTimeout(timer);
    }
    try {
      await this.#managed.kill();
    } catch (error) {
      this.#deps.log('error', 'Could not end every Codex process', { error: String(error) });
    }
  }

  #notified(method: string, params: Json): void {
    if (method === 'account/rateLimits/updated') {
      const windows = this.#limits.merge(readSnapshot(params.rateLimits));
      // It belongs to the account. One turn is enough to pass it on.
      const [first] = this.#threads.values();
      if (windows.length > 0) first?.quota(windows);
      return;
    }
    for (const listener of [...this.#listeners]) if (listener.method === method) listener.callback(params);
    const threadId = text(params.threadId);
    if (threadId !== null) this.#threads.get(threadId)?.notify(method, params);
  }
}
