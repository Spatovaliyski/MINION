import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { Awake } from './awake.ts';
import type { ProcessInfo } from './processTree.ts';
import { WINDOWS_HELPER_SOURCE } from './windowsHelperSource.ts';

/** Generous: the first start compiles the source, and antivirus software may inspect it. */
const ANSWER_TIMEOUT_MS = 30_000;

/**
 * It works only for milliseconds at a time, but has to be quick exactly when test suites keep every
 * core busy. At normal priority a snapshot then took 5 to 12 s instead of 60 ms, and a kill a minute.
 */
const HELPER_PRIORITY = os.constants.priority.PRIORITY_HIGH;

/** FILETIME counts 100 ns steps since 1601. */
const EPOCH_OFFSET_MS = 11_644_473_600_000;

/** Reads its own source from stdin, so there is no script file and no command-line length limit. */
const BOOTSTRAP =
  "$ErrorActionPreference='Stop'; $n=[int][Console]::In.ReadLine(); $b=New-Object char[] $n; " +
  '[void][Console]::In.ReadBlock($b,0,$n); Add-Type -TypeDefinition (New-Object string (,$b)); [OrcHelper]::Run()';

interface Waiting {
  resolve(text: string): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

/** The helper could not be started or stopped answering. Anything it was asked to do may not have happened. */
export class HelperError extends Error {}

export interface WindowsHelper {
  /** Starting takes about a second, so do it before the first answer is needed. */
  warmUp(): void;
  snapshot(): Promise<ProcessInfo[]>;
  /** Ends each process that still has the given creation time and waits up to 2 s for it to go. */
  kill(processes: ProcessInfo[]): Promise<void>;
  /** `mains` looks once whether the computer is on its battery, so it has to be said again from time to time. */
  setAwake(awake: Awake): Promise<void>;
  /** Of all processors, without the second threads that they may have. */
  cores(): Promise<number>;
}

const parseSnapshot = (text: string): ProcessInfo[] =>
  text
    .split(';')
    .filter(row => row !== '')
    .map(row => {
      const [pid, ppid, created, memory, marker] = row.split(',') as [string, string, string, string, string];
      return {
        pid: Number(pid),
        ppid: Number(ppid),
        group: null,
        startedMs: Number(created) / 10_000 - EPOCH_OFFSET_MS,
        exactStart: created,
        memory: Number(memory),
        marker: marker === '' ? null : marker,
      };
    });

/**
 * One helper process for the whole app. It ends by itself when its stdin closes, so also when the
 * daemon dies, and it never keeps Node running unless an answer is pending.
 */
export const createWindowsHelper = (systemRoot: string): WindowsHelper => {
  let child: ChildProcessWithoutNullStreams | null = null;
  let nextId = 1;
  let awake: Awake = 'off';
  const waiting = new Map<string, Waiting>();

  const holdNode = (current: ChildProcessWithoutNullStreams) => {
    for (const handle of [current, current.stdin, current.stdout, current.stderr] as unknown as NodeJS.Timeout[]) {
      if (waiting.size > 0) handle.ref();
      else handle.unref();
    }
  };

  const fail = (current: ChildProcessWithoutNullStreams, reason: string) => {
    if (child !== current) return;
    child = null;
    current.kill();
    for (const request of waiting.values()) {
      clearTimeout(request.timer);
      request.reject(new HelperError(`The Windows process helper failed: ${reason}`));
    }
    waiting.clear();
  };

  const start = (): ChildProcessWithoutNullStreams => {
    if (child) return child;
    const current = spawn(
      path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', BOOTSTRAP],
      {
        // PSModulePath is left out on purpose: the one from PowerShell 7 stops Add-Type from loading.
        env: { SystemRoot: systemRoot, windir: systemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir() },
        cwd: systemRoot,
        windowsHide: true,
        stdio: 'pipe',
      },
    );
    child = current;
    if (current.pid !== undefined) {
      try {
        os.setPriority(current.pid, HELPER_PRIORITY);
      } catch {
        // It is only slower then.
      }
    }
    let line = '';
    let errors = '';
    current.stdout.setEncoding('latin1').on('data', (chunk: string) => {
      const lines = (line + chunk).split('\n');
      line = lines.pop() ?? '';
      for (const complete of lines) {
        const [id = '', status, ...rest] = complete.split(' ');
        const request = waiting.get(id);
        if (!request) continue;
        waiting.delete(id);
        clearTimeout(request.timer);
        if (status === 'ok') request.resolve(rest.join(' '));
        else request.reject(new HelperError(rest.join(' ')));
      }
      holdNode(current);
    });
    current.stderr.setEncoding('latin1').on('data', (chunk: string) => {
      errors = (errors + chunk).slice(0, 2000);
    });
    current.stdin.on('error', () => {});
    current.on('error', error => fail(current, error.message));
    current.on('close', code => fail(current, errors.trim() || `it ended with code ${code}`));
    current.stdin.write(`${WINDOWS_HELPER_SOURCE.length}\n${WINDOWS_HELPER_SOURCE}`);
    // The flag belongs to the helper that ended.
    if (awake !== 'off') current.stdin.write(`0 awake ${awake}\n`);
    holdNode(current);
    return current;
  };

  const ask = (request: string) =>
    new Promise<string>((resolve, reject) => {
      const current = start();
      const id = String(nextId++);
      const timer = setTimeout(() => fail(current, 'no answer in time'), ANSWER_TIMEOUT_MS);
      waiting.set(id, { resolve, reject, timer });
      holdNode(current);
      current.stdin.write(`${id} ${request}\n`);
    });

  return {
    warmUp: () => void start(),
    snapshot: async () => parseSnapshot(await ask('snapshot')),
    kill: async processes => {
      if (processes.length > 0) await ask(`kill ${processes.map(({ pid, exactStart }) => `${pid}:${exactStart}`).join(',')}`);
    },
    setAwake: async wanted => {
      awake = wanted;
      if (wanted !== 'off' || child) await ask(`awake ${wanted}`);
    },
    cores: async () => Number(await ask('cores')),
  };
};
