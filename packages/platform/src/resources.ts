import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Os } from './environment.ts';

/** Shorter samples jump around. */
const MIN_SAMPLE_MS = 250;

export const createCpuMeter = () => {
  const sample = () => {
    let busy = 0;
    let total = 0;
    for (const { times } of os.cpus()) {
      const all = times.user + times.nice + times.sys + times.idle + times.irq;
      total += all;
      busy += all - times.idle;
    }
    return { busy, total, atMs: performance.now() };
  };
  let last = sample();
  /** Average over the time since the previous call. */
  return async (): Promise<number> => {
    const from = last;
    const missing = MIN_SAMPLE_MS - (performance.now() - from.atMs);
    if (missing > 0) await sleep(missing);
    const now = sample();
    last = now;
    const total = now.total - from.total;
    return total > 0 ? Math.min(100, Math.max(0, ((now.busy - from.busy) / total) * 100)) : 0;
  };
};

/** What macOS can hand out at once. os.freemem() leaves out caches there and is always close to zero. */
export const parseVmStat = (output: string): number | null => {
  const pageSize = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  const pages = ['free', 'inactive', 'speculative', 'purgeable'].map(kind => Number(new RegExp(`^Pages ${kind}:\\s+(\\d+)`, 'm').exec(output)?.[1] ?? 0));
  const free = pages.reduce((sum, count) => sum + count, 0) * pageSize;
  return Number.isFinite(free) && free > 0 ? free : null;
};

export const freeMemory = (system: Os): Promise<number> =>
  system === 'windows'
    ? Promise.resolve(os.freemem())
    : new Promise(resolve => {
        execFile('/usr/bin/vm_stat', { timeout: 5_000 }, (_error, stdout) => resolve(Math.min(parseVmStat(stdout) ?? os.freemem(), os.totalmem())));
      });

/** Works for a folder that doesn't exist yet: it will be on the disk of its nearest existing parent. */
export const diskSpace = async (folder: string): Promise<{ free: number; total: number }> => {
  for (let current = path.resolve(folder); ; current = path.dirname(current)) {
    try {
      const { bavail, blocks, bsize } = await statfs(current);
      return { free: bavail * bsize, total: blocks * bsize };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(current) === current) throw error;
    }
  }
};
export const freeDisk = async (folder: string): Promise<number> => (await diskSpace(folder)).free;

/** Node only counts threads, and a processor can have two for each core. */
export const macosCores = (): Promise<number> =>
  new Promise((resolve, reject) => {
    execFile('/usr/sbin/sysctl', ['-n', 'hw.physicalcpu'], { timeout: 5_000 }, (error, stdout) => (error ? reject(error) : resolve(Number(stdout))));
  });
