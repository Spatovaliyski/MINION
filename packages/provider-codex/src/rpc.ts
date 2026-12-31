import type { Log, Managed } from '@orc/contracts';
import { record, type Json, type RequestId } from './protocol.ts';

/** Local answers are quick. Calls that need the network or the owner pass their own time. */
export const CALL_TIMEOUT_MS = 15_000;

/** Far more than any real message. Without a limit one endless line would take the daemon's memory. */
const MAX_LINE_LENGTH = 64 * 1024 * 1024;

export const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

export class RpcError extends Error {
  /** `timeout` and `closed` are ours. A number was sent by the other side. */
  readonly code: number | 'timeout' | 'closed';

  constructor(code: RpcError['code'], message: string) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

export interface RpcHandlers {
  notify(method: string, params: Json): void;
  /** The result is sent back. A thrown RpcError is sent with its code. */
  request(id: RequestId, method: string, params: Json): Promise<unknown>;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: RpcError): void;
  timer: NodeJS.Timeout;
}

/** JSON-RPC as Codex speaks it: one JSON object per line, without the `jsonrpc` field. */
export class RpcConnection {
  /** Never rejects. After it, every call fails at once instead of waiting for an answer. */
  readonly closed: Promise<string>;
  readonly #managed: Managed;
  readonly #handlers: RpcHandlers;
  readonly #log: Log;
  readonly #pending = new Map<RequestId, Pending>();
  #nextId = 1;
  #closedReason: string | null = null;
  #lastError = '';

  constructor(managed: Managed, handlers: RpcHandlers, log: Log) {
    this.#managed = managed;
    this.#handlers = handlers;
    this.#log = log;

    const decoder = new TextDecoder();
    let rest = '';
    let isBroken = false;
    const { promise: broken, resolve: giveUp } = Promise.withResolvers<{ reason: string }>();
    managed.onStdout(chunk => {
      if (isBroken) return;
      const lines = decoder.decode(chunk, { stream: true }).split('\n');
      lines[0] = rest + lines[0];
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim()) this.#receive(line);
      if (rest.length <= MAX_LINE_LENGTH) return;
      isBroken = true;
      rest = '';
      managed
        .kill()
        .catch((error: unknown) => log('error', 'Could not end a Codex process that went wrong', { error: String(error) }))
        .finally(() => giveUp({ reason: 'Codex wrote a line that is too long' }));
    });
    // Has to be read even when nobody wants it, or Codex would block on a full pipe.
    const errors = new TextDecoder();
    managed.onStderr(chunk => {
      this.#lastError = (this.#lastError + errors.decode(chunk, { stream: true })).slice(-4000);
    });

    const exited = managed.exit.then(({ code, signal, error }) => (isBroken ? broken : { reason: error ?? `Codex stopped unexpectedly (${signal ?? `exit code ${code}`})` }));
    this.closed = Promise.race([exited, broken]).then(({ reason }) => {
      this.#closedReason = reason;
      for (const { reject, timer } of this.#pending.values()) {
        clearTimeout(timer);
        reject(new RpcError('closed', reason));
      }
      this.#pending.clear();
      return reason;
    });
  }

  get isClosed(): boolean {
    return this.#closedReason !== null;
  }

  /**
   * The last line Codex wrote to its error output, such as a mistake in config.toml. Use it
   * only before the first login or turn: later output could contain prompts or login details.
   */
  startupError(): string {
    const plain = this.#lastError.replace(/\u001b\[[0-9;]*m/g, '').trim();
    return (plain.split(/\r?\n/).at(-1) ?? '').slice(0, 400);
  }

  call(method: string, params?: object, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    if (this.#closedReason !== null) return Promise.reject(new RpcError('closed', this.#closedReason));
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new RpcError('timeout', `Codex did not answer ${method} within ${Math.round(timeoutMs / 1000)} seconds`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#write({ id, method, params });
    });
  }

  notify(method: string): void {
    this.#write({ method });
  }

  #write(message: Json): void {
    if (this.#closedReason === null) this.#managed.stdin.write(`${JSON.stringify(message)}\n`);
  }

  #receive(line: string): void {
    let message: Json;
    try {
      message = record(JSON.parse(line));
    } catch {
      this.#log('warn', 'Codex wrote a line that is not JSON');
      return;
    }
    const { id, method } = message;
    const hasId = typeof id === 'string' || typeof id === 'number';

    if (typeof method === 'string') {
      if (hasId) void this.#answer(id, method, record(message.params));
      else this.#notified(method, record(message.params));
      return;
    }
    const pending = hasId ? this.#pending.get(id) : undefined;
    if (!hasId || !pending) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    if (message.error === undefined) {
      pending.resolve(message.result);
      return;
    }
    const error = record(message.error);
    pending.reject(
      new RpcError(typeof error.code === 'number' ? error.code : INTERNAL_ERROR, typeof error.message === 'string' ? error.message : 'Codex reported an error'),
    );
  }

  #notified(method: string, params: Json): void {
    try {
      this.#handlers.notify(method, params);
    } catch (error) {
      this.#log('error', 'Could not handle a Codex notification', { method, error: String(error) });
    }
  }

  async #answer(id: RequestId, method: string, params: Json): Promise<void> {
    try {
      this.#write({ id, result: await this.#handlers.request(id, method, params) });
    } catch (error) {
      const known = error instanceof RpcError && typeof error.code === 'number';
      if (!known) this.#log('error', 'Could not handle a Codex request', { method, error: String(error) });
      // Codex waits for every answer, so even a failure of ours has to reach it.
      this.#write({ id, error: known ? { code: error.code, message: error.message } : { code: INTERNAL_ERROR, message: 'The client could not handle this request' } });
    }
  }
}
