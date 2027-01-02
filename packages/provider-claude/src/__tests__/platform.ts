import { execFileSync, spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CommandResult, Exit, Managed, Platform, ProcOwner } from '@orc/contracts';

/** Enough of a Platform to run the fake CLI: scripts go through Node, and killing takes the whole tree. */
export const createTestPlatform = (env: () => Record<string, string>) => {
  const started: { pid: number; owner: ProcOwner | null; args: string[]; ended: boolean }[] = [];
  /** How many programs run now, and how many did at the same time at most. */
  const running = { now: 0, most: 0 };
  const terminals: { args: string[]; env: Record<string, string> }[] = [];

  const start = (exe: string, args: string[], options: { cwd: string; env: Record<string, string>; owner: ProcOwner | null }): Managed => {
    const [file, argv] = exe === 'node' ? [process.execPath, args] : exe.endsWith('.mjs') ? [process.execPath, [exe, ...args]] : [exe, args];
    const child = spawn(file, argv, { cwd: options.cwd, env: options.env, windowsHide: true, detached: process.platform !== 'win32' });
    const entry = { pid: child.pid ?? 0, owner: options.owner, args, ended: false };
    if (child.pid) started.push(entry);
    child.once('exit', () => (entry.ended = true));
    child.stdin.on('error', () => {});
    running.now += 1;
    running.most = Math.max(running.most, running.now);
    let exited = false;
    const exit = new Promise<Exit>(resolve => {
      child.once('error', error => resolve({ code: null, signal: null, error: error.message }));
      child.once('close', (code, signal) => resolve({ code, signal }));
    }).finally(() => {
      exited = true;
      running.now -= 1;
    });
    return {
      ref: child.pid ? { pid: child.pid, startedAt: '', marker: '' } : null,
      stdin: { write: data => void child.stdin.write(data), end: () => void child.stdin.end() },
      onStdout: callback => void child.stdout.on('data', callback),
      onStderr: callback => void child.stderr.on('data', callback),
      exit,
      async kill() {
        if (!child.pid || (exited && process.platform === 'win32')) return;
        try {
          if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
          else process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
        await exit;
      },
    };
  };

  const unused = (): never => {
    throw new Error('Not part of the test platform');
  };
  const platform: Platform = {
    system: 'linux',
    claudeSandbox: false,
    minimalEnv: extra => ({ ...env(), ...extra }),
    spawn: start,
    async exec(exe, args, options): Promise<CommandResult> {
      const child = start(exe, args, { ...options, owner: null });
      let [stdout, stderr, timedOut] = ['', '', false];
      child.onStdout(chunk => (stdout += Buffer.from(chunk).toString()));
      child.onStderr(chunk => (stderr += Buffer.from(chunk).toString()));
      const timer = setTimeout(() => ((timedOut = true), void child.kill()), options.timeoutMs);
      const exit = await child.exit;
      clearTimeout(timer);
      return { ...exit, stdout, stderr, timedOut, truncated: false };
    },
    async privateDir(path) {
      await mkdir(path, { recursive: true });
    },
    findEditors: () => [],
    openFolder: unused,
    async openTerminal(_exe, args, options) {
      terminals.push({ args, env: options.env });
    },
    dataDir: () => join(tmpdir(), 'orc-claude-unused'),
    computerName: unused,
    localName: async () => 'test',
    findProgram: unused,
    programPackage: unused,
    installProgram: unused,
    removeProgram: unused,
    tidyPrograms: unused,
    shell: unused,
    onProcess: unused,
    reap: unused,
    resources: unused,
    processor: unused,
    removeDir: unused,
    openUrl: unused,
    openShell: unused,
    keepAwake: unused,
    followShell: unused,
  };
  /** Not only by their ids: Windows soon gives the id of a program that has ended to another one. */
  const left = () => started.filter(({ pid, ended }) => !ended && isAlive(pid));
  return { platform, started, running, terminals, left };
};

export const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
