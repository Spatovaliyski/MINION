import type { ProviderAccount, ProviderDeps, QuotaWindow, SandboxCheck } from '@orc/contracts';
import { Checks } from './checks.ts';
import { readSnapshots } from './protocol.ts';
import { RateLimits } from './quota.ts';
import { missingSetup, proveSandbox } from './sandbox.ts';
import { AppServer } from './server.ts';

export interface Lease {
  server: AppServer;
  /** Never rejects. */
  release(): Promise<void>;
}

/** Owns the one app-server of an account: starts it when needed and replaces it when it has to go. */
export class CodexAccount {
  readonly account: ProviderAccount;
  readonly limits = new RateLimits();
  readonly checks = new Checks();
  readonly #deps: ProviderDeps;
  #server: AppServer | null = null;
  /** Work that would be cut off by a restart. */
  #leases = 0;
  #queue: Promise<unknown> = Promise.resolve();
  #disposed = new AbortController();
  /** The program that has shown in this account that its sandbox works. */
  #provenBy: string | null = null;

  constructor(deps: ProviderDeps, account: ProviderAccount) {
    this.#deps = deps;
    this.account = account;
  }

  get isBusy(): boolean {
    return this.#leases > 0;
  }

  /** Aborts at the next dispose. */
  get disposed(): AbortSignal {
    return this.#disposed.signal;
  }

  lease(): Promise<Lease> {
    return this.#oneAtATime(async () => {
      let server = this.#server;
      if (server && (server.rpc.isClosed || server.endedBecause !== null || (!this.isBusy && (await this.#isOutdated(server))))) {
        await server.stop('gently', 'Codex was started again.');
        server = null;
      }
      this.#server = server ??= await AppServer.start(this.#deps, this.account, this.limits);
      const leased = server;
      this.#leases += 1;
      let released = false;
      return {
        server: leased,
        release: async () => {
          if (released) return;
          released = true;
          this.#leases -= 1;
          if (!leased.hasLeftovers) return;
          await this.#oneAtATime(async () => {
            if (!this.isBusy) await leased.stop('now', 'Codex was ended, because a finished turn had left a command running.');
            else this.#deps.log('warn', 'A finished Codex turn left a command running. It ends when the other turns of this account are done', { accountId: this.account.id });
          });
        },
      };
    });
  }

  async use<T>(work: (server: AppServer) => Promise<T>): Promise<T> {
    const lease = await this.lease();
    try {
      return await work(lease.server);
    } finally {
      await lease.release();
    }
  }

  async readLimits(server: AppServer, timeoutMs?: number): Promise<QuotaWindow[]> {
    return this.limits.replace(readSnapshots(await server.rpc.call('account/rateLimits/read', undefined, timeoutMs)));
  }

  /** Asks Codex each time, but runs the test command only once per program. */
  checkSandbox(): Promise<SandboxCheck> {
    return this.use(async server => {
      const missing = await missingSetup(server);
      if (missing) return missing;
      const program = `${server.program.version} ${server.program.path}`;
      if (this.#provenBy === program) return { state: 'ready', note: null };
      const check = await proveSandbox(server, this.#deps.scratchDir);
      if (check.state === 'ready') this.#provenBy = program;
      return check;
    });
  }

  /** The next check has to prove it again. */
  forgetSandbox(): void {
    this.#provenBy = null;
  }

  /**
   * Ends the process with everything it started. The next use starts a new one.
   * The other turns in it end with `reason`.
   * With `only`, a newer process that has already taken its place is left alone.
   */
  stop(reason: string, only?: AppServer): Promise<void> {
    return this.#oneAtATime(async () => {
      const server = only ?? this.#server;
      if (server === this.#server) this.#server = null;
      await server?.stop(this.isBusy || server.hasLeftovers ? 'now' : 'gently', reason);
    });
  }

  async dispose(): Promise<void> {
    this.checks.dropWaiting();
    this.#disposed.abort();
    this.#disposed = new AbortController();
    await this.stop('The turn was stopped, because the app ended Codex for this account.');
  }

  async #isOutdated({ program }: AppServer): Promise<boolean> {
    try {
      const now = await this.#deps.program();
      return now.path !== program.path || now.version !== program.version;
    } catch {
      // A program that can't be found right now is no reason to end one that works.
      return false;
    }
  }

  #oneAtATime<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work);
    this.#queue = next.catch(() => {});
    return next;
  }
}
