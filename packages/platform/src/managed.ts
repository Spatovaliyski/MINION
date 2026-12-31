import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { OrcError, type Exit, type Managed, type ProcRef } from '@orc/contracts';
import { MARKER_VARIABLE, newMarker, startWindow } from './processTree.ts';

/** Only reached when nobody listens to a stream. The oldest output is dropped then. */
const MAX_UNREAD_BYTES = 16 * 1024 * 1024;

/** After the root has exited, a descendant may hold the pipe open. Its silence this long ends the wait. */
const QUIET_MS = 100;
/** More than a pipe can hold, so everything the root itself wrote has arrived by then. */
const LEFTOVER_BYTES = 1024 * 1024;
/** From the kill to the exit that Node reports. Only a process the system itself can't end takes longer. */
const EXIT_DEADLINE_MS = 10_000;

type Callback = (chunk: Uint8Array) => void;

const createOutput = () => {
  const callbacks: Callback[] = [];
  let unread: Uint8Array[] = [];
  let unreadBytes = 0;
  let closed = false;
  return {
    push: (chunk: Uint8Array) => {
      if (closed) return;
      if (callbacks.length > 0) {
        for (const callback of callbacks) callback(chunk);
        return;
      }
      unread.push(chunk);
      unreadBytes += chunk.byteLength;
      while (unreadBytes > MAX_UNREAD_BYTES && unread.length > 1) unreadBytes -= unread.shift()!.byteLength;
    },
    on: (callback: Callback) => {
      callbacks.push(callback);
      const missed = unread;
      unread = [];
      unreadBytes = 0;
      for (const chunk of missed) callback(chunk);
    },
    /** Later output comes from leftover descendants and belongs to no one. */
    close: () => {
      closed = true;
    },
  };
};

export interface StartOptions {
  cwd: string;
  env: Record<string, string>;
  detached: boolean;
  /** Passes the command line on as it is, for cmd.exe, which has its own quoting rules. */
  verbatim?: boolean;
  /** For a sign-in: it opens the owner's browser, which then counts as its descendant but must stay open. */
  rootOnly?: boolean;
  onStarted(ref: ProcRef): void;
  onExited(ref: ProcRef): void;
  /** Ends everything that belongs to `ref`. `exitedMs` is set once the root has exited. */
  killTree(ref: ProcRef, exitedMs: () => number | undefined): Promise<void>;
}

const isFolder = (folder: string) => statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;

export const neverStarted = (error: string | Promise<string>): Managed => ({
  ref: null,
  stdin: { write: () => {}, end: () => {} },
  onStdout: () => {},
  onStderr: () => {},
  exit: Promise.resolve(error).then(text => ({ code: null, signal: null, error: text })),
  kill: async () => {},
});

export const startManaged = (exe: string, args: string[], options: StartOptions): Managed => {
  // Node reports a missing folder as if the program were missing.
  if (!isFolder(options.cwd)) return neverStarted(`This folder does not exist: ${options.cwd}`);

  const marker = newMarker({ rootOnly: options.rootOnly ?? false });
  const env = Object.fromEntries(Object.entries(options.env).filter(([name]) => name.toUpperCase() !== MARKER_VARIABLE));
  const beforeMs = Date.now();
  let child: ChildProcess;
  try {
    child = spawn(exe, args, {
      cwd: options.cwd,
      env: { ...env, [MARKER_VARIABLE]: marker },
      detached: options.detached,
      windowsVerbatimArguments: options.verbatim ?? false,
      windowsHide: true,
      stdio: 'pipe',
    });
  } catch (error) {
    return neverStarted(`Could not start ${exe}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (child.pid === undefined) {
    const failed = child;
    return neverStarted(new Promise(resolve => failed.once('error', error => resolve(`Could not start ${exe}: ${error.message}`))));
  }

  const ref: ProcRef = { pid: child.pid, startedAt: startWindow(beforeMs, Date.now()), marker };
  const stdout = createOutput();
  const stderr = createOutput();
  let exitedMs: number | undefined;
  let bytesSinceExit = 0;
  let lastOutput = 0;

  const receive = (output: ReturnType<typeof createOutput>) => (chunk: Uint8Array) => {
    lastOutput = performance.now();
    if (exitedMs !== undefined) bytesSinceExit += chunk.byteLength;
    output.push(chunk);
  };
  child.stdout!.on('data', receive(stdout));
  child.stderr!.on('data', receive(stderr));
  // Pipe errors only repeat what the exit says.
  for (const stream of [child.stdin!, child.stdout!, child.stderr!]) stream.on('error', () => {});
  child.on('error', () => {});

  const exit = new Promise<Exit>(resolve => {
    child.once('exit', (code, signal) => {
      exitedMs = Date.now();
      lastOutput = performance.now();
      let timer: NodeJS.Timeout | undefined;
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stdout.close();
        stderr.close();
        // Keeps reading, so a leftover descendant never blocks on a full pipe, but no longer holds Node open.
        for (const stream of [child.stdout, child.stderr]) (stream as unknown as { unref?(): void }).unref?.();
        resolve({ code, signal });
      };
      const check = () => {
        const quiet = performance.now() - lastOutput;
        if (quiet >= QUIET_MS || bytesSinceExit > LEFTOVER_BYTES) settle();
        else wait(QUIET_MS - quiet);
      };
      // The immediate lets waiting output in first when the event loop was blocked and the timer is late.
      const wait = (ms: number) => {
        timer = setTimeout(() => setImmediate(check), Math.ceil(ms));
      };
      child.once('close', settle);
      wait(QUIET_MS);
      try {
        options.onExited(ref);
      } catch (error) {
        // Nobody above could catch it, and it would end the daemon with every agent. What is recorded about this process is cleaned up at the next start.
        process.emitWarning(`Could not report the end of process ${ref.pid}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  });

  try {
    options.onStarted(ref);
  } catch (error) {
    // Nobody could record it, so nobody could end it after a crash.
    child.kill('SIGKILL');
    throw error;
  }

  const kill = async () => {
    try {
      await options.killTree(ref, () => exitedMs);
    } finally {
      // The list of processes can fail or miss the root. Node knows it by more than its pid, so this can't hit another one.
      if (exitedMs === undefined) child.kill('SIGKILL');
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new OrcError('internal', `Process ${ref.pid} did not end`)), EXIT_DEADLINE_MS);
    });
    await Promise.race([exit, late]).finally(() => clearTimeout(timer));
  };
  let killing: Promise<void> | null = null;

  return {
    ref,
    stdin: {
      write: data => {
        if (child.stdin!.writable) child.stdin!.write(data);
      },
      end: () => child.stdin!.end(),
    },
    onStdout: stdout.on,
    onStderr: stderr.on,
    exit,
    // Several callers often stop the same turn at once, and each round lists every process of the system.
    kill: () => (killing ??= kill().finally(() => (killing = null))),
  };
};
