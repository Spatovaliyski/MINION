import { fork } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { waitFor } from '../testing/bench.ts';
import { FILES, leftCheckFolders, readIn, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// Each is killed in the middle and started again, with real Git and real commands.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

/** A task that waits for its checks, while the owner has committed something else. So there is a real merge, with its own gates. */
const prepare = async (mine: Record<string, string>, theirs: Record<string, string>, files = FILES): Promise<Id> => {
  bench = await startMergeBench(files, { idle: true });
  const id = await bench.submit({ files: mine });
  await bench.commit(theirs);
  await bench.close();
  return id;
};

/** Runs the queue in another process, until that ends itself at this step or is ended by `stop`. */
const crash = async (moment: string, stop: () => boolean = () => false): Promise<void> => {
  const child = fork(path.join(import.meta.dirname, 'testing', 'merge-crash.ts'), [bench.dir, moment], { stdio: 'inherit', execArgv: process.execArgv });
  try {
    await waitFor('the crash', () => child.exitCode !== null || child.signalCode !== null || stop(), 120_000);
  } finally {
    child.kill('SIGKILL');
  }
};
const crashAt = async (moment: string): Promise<void> => {
  await crash(moment);
  expect(existsSync(path.join(bench.dir, 'crashed')) && readIn(bench.dir, 'crashed')).toBe(moment);
};
const expectNothingLeft = async (): Promise<void> => {
  expect(bench.store.read.runningGateRuns()).toEqual([]);
  expect(await bench.repoGit('status', '--porcelain')).toBe('');
  expect(await bench.repoGit('symbolic-ref', 'HEAD')).toBe('refs/heads/main');
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
};

it.each([
  'git worktree add',
  'tx gates_passed, merge_approved',
  // The base is stored, then the merge is made, then its result is stored.
  'tx task.updated',
  'git merge',
  'tx task.updated#2',
  'tx merge gate.finished test',
  'tx merge_recorded',
])('merges once and only what was checked, after a crash at: %s', async moment => {
  const id = await prepare({ 'new.txt': 'New\n' }, { 'theirs.txt': 'Theirs\n' });
  await crashAt(moment);
  await bench.reopen();
  const { headSha, mergeSha, baseSha } = await bench.inState(id, 'merged');
  await bench.until('the folder to go', () => bench.task(id).worktree === null);
  expect(await bench.base()).toBe(mergeSha);
  // The first commit, the owner's, the task's and one merge. Nothing twice and nothing lost.
  expect(await bench.repoGit('rev-list', '--count', 'main')).toBe('4');
  expect(await bench.repoGit('rev-list', '--count', `${baseSha}..${headSha}`)).toBe('1');
  expect([await bench.onBase('new.txt'), await bench.onBase('theirs.txt')]).toEqual(['New\n', 'Theirs\n']);
  expect(bench.events('merge.finished')).toHaveLength(1);
  expect(bench.store.read.gateRuns({ taskId: id, sha: mergeSha! }).filter(run => run.gate === 'test' && run.status === 'passed')).toHaveLength(1);
  await expectNothingLeft();
});

it('knows after a crash that the base branch has moved already, even with a new commit on top', async () => {
  const id = await prepare({ 'new.txt': 'New\n' }, { 'theirs.txt': 'Theirs\n' });
  await crashAt('git merge#2');
  const landed = await bench.base();
  const later = await bench.commit({ 'later.txt': 'Later\n' });
  await bench.reopen();
  expect((await bench.inState(id, 'merged')).mergeSha).toBe(landed);
  expect(await bench.base()).toBe(later);
  expect(bench.events('merge.finished')).toHaveLength(1);
  await expectNothingLeft();
});

it.each(['git merge', 'tx merge gate.finished test'])('never lets work in that fails together with the base branch, after a crash at: %s', async moment => {
  const id = await prepare({ 'b.txt': 'b\n' }, { 'a.txt': 'a\n' });
  await crashAt(moment);
  const before = await bench.base();
  await bench.reopen();
  // Checked once more, but it costs its worker only one pass.
  expect(await bench.inState(id, 'ready', 'merged')).toMatchObject({ state: 'ready', correctivePasses: 1 });
  expect(bench.messages(`task:${id}`)).toHaveLength(1);
  expect(await bench.base()).toBe(before);
  await expectNothingLeft();
});

it('ends a gate that has survived the crash before it starts the next one', async () => {
  const pidFile = 'the-pid';
  // The first one would run for ever. The second fails when it finds the first still there.
  const script = (dir: string): string => `const fs = require('fs'), file = require('path').join(${JSON.stringify(dir)}, '${pidFile}');
if (!fs.existsSync(file)) { fs.writeFileSync(file, String(process.pid)); setInterval(() => {}, 1000); }
else try { process.kill(Number(fs.readFileSync(file, 'utf8')), 0); console.error('still there'); process.exitCode = 1; } catch {}`;
  bench = await startMergeBench(FILES, { idle: true });
  await bench.commit({ 'check.cjs': script(bench.dir) });
  const id = await bench.submit({ files: { 'new.txt': 'New\n' } });
  await bench.close();
  // Written a moment after the file has appeared.
  await crash('never', () => existsSync(path.join(bench.dir, pidFile)) && readFileSync(path.join(bench.dir, pidFile), 'utf8') !== '');
  await bench.reopen();
  await bench.inState(id, 'merged');
  expect(bench.store.read.gateRuns({ taskId: id }).filter(run => run.gate === 'test').map(run => run.status)).toEqual(['aborted', 'passed']);
  await expectNothingLeft();
});
