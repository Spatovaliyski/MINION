import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import type { SpawnedProcess, SpawnOptions } from '@anthropic-ai/claude-agent-sdk';
import { OrcError, type Log, type Managed, type Platform, type ProcOwner } from '@orc/contracts';

const STDERR_TAIL = 4000;
/** Far more than a message with images needs. Without a limit one endless line would take the daemon's memory. */
const MAX_LINE_BYTES = 64 * 1024 * 1024;

/** Runs the SDK's child through the Platform, so its pid is recorded and its whole tree can be ended. */
export interface Child {
  spawn(options: SpawnOptions): SpawnedProcess;
  /** The last of what it wrote to stderr. Not redacted. */
  stderr(): string;
  /** Resolves when the root process has exited, at once if none was started. */
  exited(): Promise<void>;
  /** Never rejects: a tree that can't be ended is logged, and the turn still gets its `done`. */
  kill(): Promise<void>;
}

export const endTree = (managed: Managed, log: Log): Promise<void> =>
  managed.kill().catch((error: unknown) => log('error', 'Could not end Claude Code', { pid: managed.ref?.pid, error: String(error) }));

export const createChild = ({ platform, log }: { platform: Platform; log: Log }, exe: string, cwd: string, owner: ProcOwner): Child => {
  let managed: Managed | null = null;
  let tail = '';
  let ended = false;

  return {
    spawn(options) {
      // The SDK can get here late. Nobody would end a process started now.
      if (ended) throw new Error('Stopped before the start.');
      // A script is started as `node <path>`, everything else directly.
      if (options.command !== exe && options.args[0] !== exe) {
        throw new OrcError('unavailable', 'The SDK tried to start another program than the chosen Claude Code.');
      }
      const env = Object.fromEntries(Object.entries(options.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
      const process = platform.spawn(options.command, options.args, { cwd: options.cwd ?? cwd, env, owner });
      managed = process;
      const decoder = new TextDecoder();
      process.onStderr(chunk => {
        tail = (tail + decoder.decode(chunk, { stream: true })).slice(-STDERR_TAIL);
      });
      return asSpawnedProcess(process, () => endTree(process, log), () => {
        tail = 'Claude Code wrote a line that is too long.';
      });
    },
    stderr: () => tail.trim(),
    exited: async () => void (await managed?.exit),
    kill: async () => {
      ended = true;
      if (managed) await endTree(managed, log);
    },
  };
};

const asSpawnedProcess = (managed: Managed, end: () => Promise<void>, onEndlessLine: () => void): SpawnedProcess => {
  const events = new EventEmitter();
  // Without a listener an `error` event would end the daemon.
  events.on('error', () => {});
  let exitCode: number | null = null;
  let signalCode: NodeJS.Signals | null = null;
  let killed = false;

  const stdin = new Writable({
    write(chunk: Uint8Array, _encoding, callback) {
      managed.stdin.write(chunk);
      callback();
    },
    final(callback) {
      managed.stdin.end();
      callback();
    },
  });
  const stdout = new Readable({ read() {} });
  let lineBytes = 0;
  let closed = false;
  const close = () => {
    if (!closed) stdout.push(null);
    closed = true;
  };
  managed.onStdout(chunk => {
    if (closed) return;
    const lineEnd = chunk.lastIndexOf(10);
    lineBytes = lineEnd < 0 ? lineBytes + chunk.byteLength : chunk.byteLength - lineEnd - 1;
    if (lineBytes <= MAX_LINE_BYTES) return void stdout.push(chunk);
    onEndlessLine();
    close();
    void end();
  });

  void managed.exit.then(({ code, signal, error }) => {
    exitCode = code;
    signalCode = signal as NodeJS.Signals | null;
    close();
    if (error !== undefined) events.emit('error', new Error(error));
    events.emit('exit', code, signalCode);
  });

  return {
    stdin,
    stdout,
    get killed() {
      return killed;
    },
    get exitCode() {
      return exitCode;
    },
    get signalCode() {
      return signalCode;
    },
    // Always the whole tree: the SDK would end only the program itself and leave its commands running.
    kill() {
      killed = true;
      void end();
      return true;
    },
    on: (event: string, listener: (...args: never[]) => void) => void events.on(event, listener as (...args: unknown[]) => void),
    once: (event: string, listener: (...args: never[]) => void) => void events.once(event, listener as (...args: unknown[]) => void),
    off: (event: string, listener: (...args: never[]) => void) => void events.off(event, listener as (...args: unknown[]) => void),
  };
};
