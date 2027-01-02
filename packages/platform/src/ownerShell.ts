import type { CommandResult, Exit, Log, Managed } from '@orc/contracts';
import { SHELL_NAMES } from './environment.ts';

const MARK = '__MINION_SHELL__';
const ASK_TIMEOUT_MS = 10_000;
/** Starting somebody's shell with all its settings can take seconds. */
const ASK_AGAIN_MS = 60_000;
/** What a shell ends with when it doesn't find a program. */
const NOT_FOUND = 127;

/**
 * For the owner's shell, whichever that is. It only starts a plain one, which sees just what programs started there would see, and which
 * knows this way of writing it. Each variable stands between two marks, because a value can have several lines.
 */
export const ASK_COMMAND = `/bin/sh -c 'printf "%s" "${MARK}${SHELL_NAMES.map(name => `${name}=\${${name}-}${MARK}`).join('')}"'`;

/** What the shell printed between the marks. Its startup files may print anything around them. Null without a PATH. */
export const variablesIn = (output: string): Map<string, string> | null => {
  const found = new Map<string, string>();
  for (const part of output.split(MARK).slice(1, -1)) {
    const at = part.indexOf('=');
    const [name, value] = [part.slice(0, at), part.slice(at + 1)];
    if (SHELL_NAMES.includes(name) && value.trim() !== '') found.set(name, value);
  }
  return found.has('PATH') ? found : null;
};

export interface OwnerShellDeps {
  /** Changed in place, so that all that reads it from then on has the new values. */
  env: NodeJS.ProcessEnv;
  /** Runs one command line in the owner's shell, with its startup files. Null where programs have all of it anyway. */
  ask: ((line: string, timeoutMs: number) => Promise<Pick<CommandResult, 'stdout' | 'code' | 'timedOut'>>) | null;
  now?(): number;
}

export const createOwnerShell = ({ env, ask, now = () => performance.now() }: OwnerShellDeps) => {
  let log: Log | null = null;
  let last: { at: number; done: Promise<void> } | null = null;

  const askNow = async (): Promise<void> => {
    const { stdout, code, timedOut } = await ask!(ASK_COMMAND, ASK_TIMEOUT_MS);
    const found = variablesIn(stdout);
    // Never what it printed: that can hold passwords.
    if (!found) return log?.('warn', 'Your shell did not say where programs are, so those that only it knows are not found here', { code, timedOut });
    // What MINION itself was started with stays behind it: it may have been started in a terminal that knows more than a new one.
    const folders = [found.get('PATH')!, env.PATH ?? ''].join(':').split(':');
    found.set('PATH', [...new Set(folders)].filter(folder => folder !== '').join(':'));
    for (const [name, value] of found) env[name] = value;
  };
  const askAgain = (): Promise<void> => {
    if (!last || now() - last.at >= ASK_AGAIN_MS) last = { at: now(), done: askNow() };
    return last.done;
  };

  return {
    follow: async (options: { log: Log; isNow: boolean }): Promise<void> => {
      log = options.log;
      if (ask && options.isNow) await askAgain();
    },
    /** For a program that wasn't found. Null when there is nothing new to try it with. `fresh`: what a program gets by then. */
    newer: async (used: Record<string, string>, fresh: () => Record<string, string>): Promise<Record<string, string> | null> => {
      if (!ask || !log) return null;
      await askAgain();
      const next = { ...used, ...Object.fromEntries(Object.entries(fresh()).filter(([name]) => SHELL_NAMES.includes(name))) };
      return Object.entries(next).some(([name, value]) => used[name] !== value) ? next : null;
    },
  };
};

/** Starts a command line once more if it ended without finding a program and `again` knows something new. To its caller both are one. */
export const withSecondTry = (first: Managed, again: () => Promise<Managed | null>): Managed => {
  const listeners: { out: ((chunk: Uint8Array) => void)[]; err: ((chunk: Uint8Array) => void)[] } = { out: [], err: [] };
  let current = first;
  let isKilled = false;
  let isInputOver = false;

  const exit = first.exit.then(async (ended): Promise<Exit> => {
    if (ended.code !== NOT_FOUND || isKilled) return ended;
    // What it left running would be in the way of the next one.
    await first.kill().catch(() => {});
    const second = isKilled ? null : await again();
    if (!second) return ended;
    current = second;
    if (isKilled) void second.kill().catch(() => {});
    for (const listener of listeners.out) second.onStdout(listener);
    for (const listener of listeners.err) second.onStderr(listener);
    if (isInputOver) second.stdin.end();
    return second.exit;
  });

  return {
    get ref() {
      return current.ref;
    },
    stdin: {
      write: data => current.stdin.write(data),
      end: () => {
        isInputOver = true;
        current.stdin.end();
      },
    },
    onStdout: listener => {
      listeners.out.push(listener);
      current.onStdout(listener);
    },
    onStderr: listener => {
      listeners.err.push(listener);
      current.onStderr(listener);
    },
    exit,
    kill: () => {
      isKilled = true;
      return current.kill();
    },
  };
};
