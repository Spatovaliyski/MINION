import { execFile } from 'node:child_process';
import os from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { OrcError } from '@orc/contracts';
import { findTree, MARKER_VARIABLE, type ProcessInfo, type TreeRoot } from './processTree.ts';
import type { WindowsHelper } from './windowsHelper.ts';

/** How this system lists and ends processes. */
export interface ProcessTable {
  /** How far a start time may be off from our own clock readings. */
  toleranceMs: number;
  snapshot(): Promise<ProcessInfo[]>;
  /** `force` is false for a first, polite request. Returns before slow processes are gone. */
  stop(processes: ProcessInfo[], force: boolean): Promise<void>;
}

const POLITE_MS = 3_000;
const GIVE_UP_MS = 20_000;

export const windowsTable = (helper: WindowsHelper): ProcessTable => ({
  toleranceMs: 100,
  snapshot: helper.snapshot,
  // Windows has no polite request that a program without a window would receive.
  stop: helper.kill,
});

/** pid, ppid, pgid, resident KB, state, five words of start time in UTC, then the command with its environment. */
const PS_ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w+ \w+\s+\d+ [\d:]+ \d+)(.*)$/;
const MARKER = new RegExp(` ${MARKER_VARIABLE}=([A-Za-z0-9-]+)(?: |$)`);

export const parsePs = (output: string): ProcessInfo[] =>
  output.split('\n').flatMap(line => {
    const match = PS_ROW.exec(line);
    // A zombie has ended already and only waits for its parent.
    if (!match || match[5]!.startsWith('Z')) return [];
    const startedMs = Date.parse(`${match[6]} UTC`);
    if (Number.isNaN(startedMs)) return [];
    return {
      pid: Number(match[1]),
      ppid: Number(match[2]),
      group: Number(match[3]),
      startedMs,
      exactStart: match[6]!,
      memory: Number(match[4]) * 1024,
      marker: MARKER.exec(match[7]!)?.[1] ?? null,
    };
  });

export const macosTable = (): ProcessTable => ({
  // ps shows whole seconds.
  toleranceMs: 2_000,
  snapshot: () =>
    new Promise((resolve, reject) => {
      execFile(
        '/bin/ps',
        ['-axwwE', '-o', 'pid=,ppid=,pgid=,rss=,stat=,lstart=,command='],
        { env: { LC_ALL: 'C', TZ: 'UTC0' }, maxBuffer: 256 * 1024 * 1024, timeout: 10_000 },
        (error, stdout) => (error ? reject(new Error('Could not list the running processes', { cause: error.code })) : resolve(parsePs(stdout))),
      );
    }),
  stop: async (processes, force) => {
    for (const { pid } of processes) {
      try {
        process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
      } catch {
        // Already gone. If it may not be killed, the next snapshot still shows it.
      }
    }
  },
});

const bootedMs = () => Date.now() - os.uptime() * 1000;

export const treesIn = (table: ProcessTable, snapshot: ProcessInfo[], roots: Iterable<TreeRoot>): ProcessInfo[] => {
  const rules = { toleranceMs: table.toleranceMs, bootedMs: bootedMs() };
  const found = new Map<number, ProcessInfo>();
  for (const root of roots) for (const info of findTree(snapshot, root, rules)) found.set(info.pid, info);
  return [...found.values()];
};

/**
 * Looks and kills until nothing is left, because a process can start another one between the two.
 * Rejects when something survives, so that nobody deletes a folder that is still in use.
 */
export const stopTrees = async (table: ProcessTable, roots: () => TreeRoot[]): Promise<{ first: ProcessInfo[]; killed: number[] }> => {
  const startedMs = Date.now();
  const seen = new Set<number>();
  let first: ProcessInfo[] | null = null;
  for (;;) {
    const snapshot = await table.snapshot();
    first ??= snapshot;
    const alive = treesIn(table, snapshot, roots());
    if (alive.length === 0) return { first, killed: [...seen] };
    const elapsed = Date.now() - startedMs;
    if (elapsed > GIVE_UP_MS) {
      throw new OrcError('internal', `Could not stop these processes: ${alive.map(({ pid }) => pid).join(', ')}`);
    }
    const force = elapsed > POLITE_MS;
    const targets = force ? alive : alive.filter(({ pid }) => !seen.has(pid));
    for (const { pid } of alive) seen.add(pid);
    if (targets.length > 0) await table.stop(targets, force);
    await sleep(targets.length > 0 ? 20 : 100);
  }
};
