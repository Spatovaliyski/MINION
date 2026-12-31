import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { HoldRecord, Id } from '@orc/contracts';
import { releaseHold } from '../tasks/holds.ts';
import { step } from '../tasks/steps.ts';
import { FILES, leftCheckFolders, readIn, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const holdOf = (id: Id): HoldRecord | undefined => bench.store.read.activeHolds({ taskId: id }, Date.now())[0];
const mergedOrder = (): Id[] => bench.events('merge.finished').map(event => event.payload.taskId);

/** Runs when a gate starts on a merge result. Awaited, so the test decides what happens in the meantime. */
const duringMerge = (job: () => Promise<unknown>) => ({
  wrapGates: (gates: Parameters<NonNullable<Parameters<typeof startMergeBench>[1]>['wrapGates'] & {}>[0]) => ({
    ...gates,
    run: async (...args: Parameters<typeof gates.run>) => {
      if (bench.store.read.gateRun(args[1].gateRunId)?.phase === 'merge') await job();
      return gates.run(...args);
    },
  }),
});

it('merges one after another, by priority and then in the order of the approvals', async () => {
  bench = await startMergeBench(FILES, { policy: 'manual' });
  const [first, second, urgent] = [
    await bench.submit({ files: { '1.txt': '1' } }),
    await bench.submit({ files: { '2.txt': '2' } }),
    await bench.submit({ files: { '3.txt': '3' }, priority: 5 }),
  ] as [Id, Id, Id];
  for (const id of [first, second, urgent]) await bench.inState(id, 'review');
  for (const id of [second, first, urgent]) bench.approve(id);
  for (const id of [first, second, urgent]) await bench.inState(id, 'merged');
  expect(mergedOrder()).toEqual([urgent, second, first]);

  const merges = bench.store.read.gateRuns({ taskId: first, phase: 'merge' }).concat(bench.store.read.gateRuns({ taskId: second, phase: 'merge' }));
  expect(merges.length).toBeGreaterThan(0);
  const end = (id: Id): number => Math.max(...bench.store.read.gateRuns({ taskId: id, phase: 'merge' }).map(run => run.endedAt!));
  const begin = (id: Id): number => Math.min(...bench.store.read.gateRuns({ taskId: id, phase: 'merge' }).map(run => run.startedAt));
  expect(begin(first)).toBeGreaterThanOrEqual(end(second));
});

it('merges in two projects at the same time', async () => {
  // On a merge result, the gate waits for the one of the other project.
  const script = (own: string, other: string, folder: string): string => `const fs = require('fs'), path = require('path');
if (!fs.existsSync('mine.txt') || !fs.existsSync('theirs.txt')) process.exit(0);
fs.writeFileSync(path.join(${JSON.stringify(folder)}, '${own}'), '');
const end = Date.now() + 40000;
const look = () => fs.existsSync(path.join(${JSON.stringify(folder)}, '${other}')) ? process.exit(0) : Date.now() > end ? process.exit(1) : setTimeout(look, 50);
look();`;
  bench = await startMergeBench(FILES, { idle: true });
  const other = await bench.addProject('project-2');
  await bench.commit({ 'check.cjs': script('one', 'two', bench.dir) });
  await bench.commit({ 'check.cjs': script('two', 'one', bench.dir) }, other);
  const ids = [await bench.submit({ files: { 'mine.txt': 'x' } }), await bench.submit({ files: { 'mine.txt': 'x' }, projectId: 'project-2' })];
  await bench.commit({ 'theirs.txt': 'x' });
  await bench.commit({ 'theirs.txt': 'x' }, other);
  await bench.reopen();
  for (const id of ids) await bench.inState(id, 'merged');
});

it('goes round again when the base branch moves, and not for ever', async () => {
  let moves = 1;
  bench = await startMergeBench(FILES, {
    idle: true,
    ...duringMerge(async () => {
      if (moves-- > 0) await bench.commit({ [`owner-${moves}.txt`]: 'x' });
    }),
  });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.commit({ 'theirs.txt': 'x' });
  await bench.start();
  // The owner's new commit is checked as well, and costs the worker nothing.
  expect(await bench.inState(id, 'merged')).toMatchObject({ correctivePasses: 0 });
  expect(await bench.onBase('owner-0.txt')).toBe('x');

  moves = 50;
  const next = await bench.submit({ files: { 'next.txt': 'x' } });
  await bench.commit({ 'again.txt': 'x' });
  const hold = await bench.until('it to give up for now', () => holdOf(next), 120_000);
  expect(hold).toMatchObject({ kind: 'base_blocked', createdBy: 'system', reason: expect.stringMatching(/^main has moved 3 times while .* The next try is at /) });
  expect(hold.expiresAt).toBeGreaterThan(Date.now());
  expect(bench.task(next)).toMatchObject({ state: 'merging', correctivePasses: 0, mergeRecorded: false });

  // The owner doesn't want to wait.
  moves = 0;
  bench.store.tx(w => bench.merging.retry(w, next, Date.now()));
  await bench.inState(next, 'merged');
  expect(await bench.repoGit('status', '--porcelain')).toBe('');
});

it('waits for a checkout that is in the way, lets others pass and goes on by itself', async () => {
  bench = await startMergeBench();
  writeFileSync(path.join(bench.repo, 'new.txt'), 'Not committed');
  const before = await bench.base();
  const id = await bench.submit({ files: { 'new.txt': 'New\n' } });
  const hold = await bench.until('the hold', () => holdOf(id));
  expect(hold).toMatchObject({ kind: 'base_blocked', expiresAt: null, reason: expect.stringContaining('new.txt') });
  expect(bench.events('merge.blocked').map(event => event.payload)).toEqual([{ taskId: id, files: ['new.txt'], checkout: expect.stringContaining('repo') }]);
  expect(readIn(bench.repo, 'new.txt')).toBe('Not committed');
  expect(await bench.base()).toBe(before);

  const other = await bench.submit({ files: { 'other.txt': 'x' } });
  await bench.inState(other, 'merged');
  expect(bench.task(id).state).toBe('merging');

  rmSync(path.join(bench.repo, 'new.txt'));
  await bench.inState(id, 'merged');
  expect(readIn(bench.repo, 'new.txt')).toBe('New\n');
  expect(bench.store.read.activeHolds({ taskId: id }, Date.now())).toEqual([]);
});

it('does not merge over changes that appear in the folder, and lets the worker look at them', async () => {
  let disturb = true;
  bench = await startMergeBench(FILES, {
    idle: true,
    wrapGit: git => ({
      ...git,
      mergeBaseInto: async (cwd, ...rest) => {
        if (disturb) writeFileSync(path.join(cwd, 'README.md'), 'Written by a program that was left running');
        disturb = false;
        return git.mergeBaseInto(cwd, ...rest);
      },
    }),
  });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.commit({ 'theirs.txt': 'x' });
  await bench.start();
  expect(await bench.until('the hold', () => holdOf(id))).toMatchObject({ kind: 'base_blocked', expiresAt: expect.any(Number) });
  bench.store.tx(w => bench.merging.retry(w, id, Date.now()));
  expect(await bench.inState(id, 'ready', 'merged')).toMatchObject({ state: 'ready', lastError: expect.stringContaining('has changed since') });
  expect(await bench.onBase('new.txt')).toBeNull();
  expect(await bench.repoGit('show', `${bench.task(id).branch}:README.md`)).toBe('Written by a program that was left running');
});

it('gives a conflict back to the worker with the merge open', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  const id = await bench.submit({ files: { 'same.txt': 'mine\n' } });
  await bench.commit({ 'same.txt': 'theirs\n' });
  await bench.start();
  const task = await bench.inState(id, 'ready');
  expect(task).toMatchObject({ correctivePasses: 1, lastError: 'The work conflicts with the latest main in same.txt' });
  expect(readIn(task.worktree!, 'same.txt')).toContain('<<<<<<<');
  expect(bench.messages(`task:${id}`)).toEqual([expect.stringContaining('same.txt')]);
  expect(await bench.repoGit('status', '--porcelain')).toBe('');

  await bench.resubmit(id, { 'same.txt': 'both\n' });
  await bench.inState(id, 'merged');
  expect(await bench.onBase('same.txt')).toBe('both\n');
});

it('stops in the middle of a merge, and ends the gate, when the owner says so', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  const pidFile = path.join(bench.dir, 'pid');
  const slow = `if (require('fs').existsSync('theirs.txt') && !require('fs').existsSync(${JSON.stringify(`${pidFile}-go`)})) { require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000); }`;
  await bench.commit({ 'check.cjs': slow });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.commit({ 'theirs.txt': 'x' });
  const before = await bench.base();
  await bench.start();
  const isAlive = (pid: number): boolean => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const inGate = async (): Promise<number> => Number(await bench.until('the gate', () => existsSync(pidFile) && readFileSync(pidFile, 'utf8')));

  const pid = await inGate();
  expect(bench.merging.pause(id)).toBe(true);
  await bench.until('the gate to end', () => !isAlive(pid));
  expect(bench.task(id).state).toBe('merging');
  expect(holdOf(id)).toMatchObject({ kind: 'owner_paused', createdBy: 'owner' });
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);

  rmSync(pidFile);
  bench.store.tx(w => releaseHold(w, holdOf(id)!.id, 'owner', Date.now()));
  const again = await inGate();
  bench.store.tx(w => step(w, id, { t: 'cancelled' }, Date.now()));
  bench.merging.halt(id);
  await bench.until('the gate to end again', () => !isAlive(again) && bench.store.read.runningGateRuns().length === 0);
  expect(await bench.base()).toBe(before);

  // The queue is free for the next one.
  writeFileSync(`${pidFile}-go`, '');
  await bench.inState(await bench.submit({ files: { 'next.txt': 'x' } }), 'merged');
  expect(bench.task(id).state).toBe('cancelled');
});
