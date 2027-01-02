import { accessSync, chmodSync, constants, lstatSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { OrcError, type ProcRef, type Pty, type PtyOptions } from '@orc/contracts';
import type { IPty } from 'node-pty';
import { envValue, type Os } from './environment.ts';
import { ownerEnv } from './opening.ts';
import { MARKER_VARIABLE, newMarker, startWindow } from './processTree.ts';
import { pathFolders } from './programs.ts';

/** From the kill to the exit that is reported. Only a process the system itself can't end takes longer. */
const EXIT_DEADLINE_MS = 10_000;
/** So long after everything was ended, a shell that is still there was not in the list. */
const MISSED_MS = 2_000;
/** The screen can close a moment before the system reports the exit code. */
const LATE_CODE_MS = 250;

export interface Shell {
  /** For the owner to read. */
  name: string;
  exe: string;
  args: string[];
}

/** Not `stat`: PowerShell from the Microsoft Store is an alias of the system, which can be started but not followed. */
const isThere = (file: string): boolean => {
  try {
    return lstatSync(file, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
};

export const findShell = ({ system, env, systemRoot, exists = isThere }: { system: Os; env: NodeJS.ProcessEnv; systemRoot: string; exists?(file: string): boolean }): Shell => {
  if (system === 'macos') {
    const own = env.SHELL;
    const exe = [...(own && path.posix.isAbsolute(own) ? [own] : []), '/bin/zsh'].find(exists) ?? '/bin/bash';
    // As a login shell, like in the system's own terminal. Otherwise the owner's PATH would be missing.
    return { name: path.posix.basename(exe), exe, args: ['-l'] };
  }
  const { join } = path.win32;
  const installed = ['ProgramFiles', 'ProgramW6432'].flatMap(name => {
    const folder = envValue(system, env, name);
    return folder ? [join(folder, 'PowerShell', '7', 'pwsh.exe')] : [];
  });
  const newer = [...pathFolders(env, system).map(folder => join(folder, 'pwsh.exe')), ...installed].find(exists);
  if (newer) return { name: 'PowerShell', exe: newer, args: ['-NoLogo'] };
  return { name: 'Windows PowerShell', exe: join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] };
};

/** What the terminal that this app was started in says about itself. Programs would believe they run in that one. */
const OTHER_TERMINAL = new Set(['TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'TERM_SESSION_ID', 'WT_SESSION', 'WT_PROFILE_ID', 'COLUMNS', 'LINES']);

export const shellEnv = (system: Os, base: NodeJS.ProcessEnv): Record<string, string> => {
  const env = Object.fromEntries(
    // Each PowerShell sets its own PSModulePath, and inheriting that of another version breaks it.
    Object.entries(ownerEnv(base)).filter(([name]) => !OTHER_TERMINAL.has(name.toUpperCase()) && !(system === 'windows' && name.toUpperCase() === 'PSMODULEPATH')),
  );
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  // Programs opened from the Finder get no language, and without one a shell shows other alphabets as question marks.
  if (system === 'macos' && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8';
  return env;
};

export interface StartPtyOptions extends PtyOptions {
  system: Os;
  shell: Shell;
  env: Record<string, string>;
  onStarted(ref: ProcRef): void;
  onExited(ref: ProcRef): void;
  /** Ends everything that belongs to `ref`. `afterRequest` follows each round of asking the programs to end. */
  killTree(ref: ProcRef, exitedMs: () => number | undefined, afterRequest: () => void): Promise<void>;
}

/** What the library keeps to itself on Windows. Without these handlers a pipe that breaks would end the daemon with every agent. */
interface Inner {
  on?(event: 'error', listener: () => void): void;
  _agent?: {
    exitCode?: number;
    inSocket?: { on(event: 'error', listener: () => void): void };
    _conoutSocketWorker?: { dispose(): void; _worker?: { on(event: 'error', listener: () => void): void } };
  };
}

/** Installers are blocked from running scripts here, and the package comes without the right to run its helper. */
const allowHelper = (): void => {
  const helper = path.join(path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json')), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
  try {
    accessSync(helper, constants.X_OK);
  } catch {
    chmodSync(helper, 0o755);
  }
};

const isFolder = (folder: string) => statSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;

export const startPty = async ({ system, shell, cwd, env, columns, rows, onData, onStarted, onExited, killTree }: StartPtyOptions): Promise<Pty> => {
  const windows = system === 'windows';
  // A program that fails to start would leave its screen open.
  if (!isFolder(cwd)) throw new OrcError('unavailable', 'This folder does not exist any more');
  const marker = newMarker();
  let pty: IPty;
  let beforeMs: number;
  try {
    if (!windows) allowHelper();
    // Only when it is needed: a computer that can't load it still gets the rest of the app.
    const { spawn } = await import('node-pty');
    beforeMs = Date.now();
    pty = spawn(shell.exe, shell.args, {
      name: env.TERM ?? 'xterm-256color',
      cols: columns,
      rows,
      cwd,
      env: { ...env, [MARKER_VARIABLE]: marker },
      // The console that comes with the package. The one of the system stays behind when its shell exits by itself.
      useConptyDll: windows,
    });
  } catch (error) {
    throw new OrcError('unavailable', `Could not start ${shell.name}: ${error instanceof Error ? error.message : String(error)}`);
  }

  const ref: ProcRef = { pid: pty.pid, startedAt: startWindow(beforeMs, Date.now()), marker };
  const inner = pty as unknown as Inner;
  const ignore = () => {};
  // What goes wrong with the pipes only repeats what the exit says.
  inner.on?.('error', ignore);
  inner._agent?.inSocket?.on('error', ignore);
  inner._agent?._conoutSocketWorker?._worker?.on('error', ignore);

  let exitedMs: number | undefined;
  let isReady = false;
  let size: [number, number] | null = null;
  const applySize = () => {
    if (size === null || exitedMs !== undefined) return;
    try {
      pty.resize(...size);
    } catch {
      // It has just ended.
    }
    size = null;
  };

  pty.onData(text => {
    onData(text);
    if (isReady) return;
    isReady = true;
    // The library puts off a size from before the first output, and would then throw where nobody can catch it.
    setImmediate(applySize);
  });

  const exit = new Promise<number>(resolve => {
    pty.onExit(({ exitCode, signal }) => {
      exitedMs = Date.now();
      const finish = (code: number | undefined) => {
        // The thread that read its output would stay for good.
        inner._agent?._conoutSocketWorker?.dispose();
        resolve(signal ? 128 + signal : (code ?? 1));
      };
      if (exitCode === undefined) setTimeout(() => finish(inner._agent?.exitCode), LATE_CODE_MS);
      else finish(exitCode);
      try {
        onExited(ref);
      } catch (error) {
        // As in managed.ts: nobody above could catch it. What is recorded is cleaned up at the next start.
        process.emitWarning(`Could not report the end of process ${ref.pid}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  });

  const endShell = (signal: NodeJS.Signals) => {
    if (exitedMs !== undefined) return;
    try {
      process.kill(ref.pid, signal);
    } catch {
      // Already gone.
    }
  };

  try {
    onStarted(ref);
  } catch (error) {
    // Nobody could record it, so nobody could end it after a crash.
    endShell('SIGKILL');
    throw error;
  }

  const kill = async () => {
    // Its last output has to be read, or its end is never reported.
    pty.resume();
    try {
      // On a Mac a shell ignores a polite request, and ends when its terminal is gone. Not before the others were asked: it links them to us.
      await killTree(ref, () => exitedMs, windows ? ignore : () => endShell('SIGHUP'));
    } catch (error) {
      endShell('SIGKILL');
      throw error;
    }
    // The list of processes can miss the shell.
    const again = setTimeout(() => endShell('SIGKILL'), MISSED_MS);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new OrcError('internal', `Process ${ref.pid} did not end`)), EXIT_DEADLINE_MS);
    });
    await Promise.race([exit, late]).finally(() => {
      clearTimeout(again);
      clearTimeout(timer);
    });
  };
  let killing: Promise<void> | null = null;

  return {
    shell: shell.name,
    exit,
    write: text => {
      if (exitedMs === undefined) pty.write(text);
    },
    resize: (newColumns, newRows) => {
      size = [newColumns, newRows];
      if (isReady) applySize();
    },
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    kill: () => (killing ??= kill().finally(() => (killing = null))),
  };
};
