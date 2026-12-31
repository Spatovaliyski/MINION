/** Ends the app in the middle of a check or merge, as a crash does. */
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { waitFor } from '../../testing/bench.ts';
import { leftCheckFolders, readIn, type MergeBench } from './merge-bench.ts';

/** Runs the queue in another process, until that ends itself at this step or is ended by `stop`. */
export const crash = async (bench: MergeBench, moment: string, stop: () => boolean = () => false): Promise<void> => {
  const child = fork(path.join(import.meta.dirname, 'merge-crash.ts'), [bench.dir, moment], { stdio: 'inherit', execArgv: process.execArgv });
  try {
    await waitFor('the crash', () => child.exitCode !== null || child.signalCode !== null || stop(), 120_000);
  } finally {
    child.kill('SIGKILL');
  }
};

export const crashAt = async (bench: MergeBench, moment: string): Promise<void> => {
  await crash(bench, moment);
  const steps = existsSync(path.join(bench.dir, 'steps.txt')) ? readIn(bench.dir, 'steps.txt') : '';
  expect(existsSync(path.join(bench.dir, 'crashed')) && readIn(bench.dir, 'crashed'), steps).toBe(moment);
};

export const expectNothingLeft = async (bench: MergeBench): Promise<void> => {
  expect(bench.store.read.runningGateRuns()).toEqual([]);
  expect(await bench.repoGit('status', '--porcelain')).toBe('');
  expect(await bench.repoGit('symbolic-ref', 'HEAD')).toBe('refs/heads/main');
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
};
