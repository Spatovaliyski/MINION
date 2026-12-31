import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id, TaskPatch } from '@orc/contracts';
import { step } from '../tasks/steps.ts';
import { runGit } from '../testing/git.ts';
import { FILES, PROJECT, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// A task that rightly changed nothing: there is no commit to check, to approve or to merge.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const codeOf = (job: () => unknown): string | null => {
  try {
    job();
    return null;
  } catch (error) {
    return `${(error as { code: string }).code}: ${(error as Error).message}`;
  }
};
const WITHOUT_GATES = { 'README.md': '# Test\n' };
const inFolder = (id: Id, ...args: string[]): Promise<string> => runGit(bench.platform, bench.task(id).worktree!, ...args);
/** Its gates fail after the merge with the latest base, which stores that merge commit. */
const failedMerge = async (): Promise<Id> => {
  bench = await startMergeBench(FILES, { idle: true });
  const id = await bench.submit({ files: { 'a.txt': 'x' } });
  await bench.commit({ 'b.txt': 'x' });
  await bench.start();
  expect(await bench.inState(id, 'ready', 'merged')).toMatchObject({ state: 'ready', mergeSha: expect.any(String) });
  return id;
};

it.each([
  ['auto', FILES],
  ['lead', FILES],
  ['manual', FILES],
  ['auto', WITHOUT_GATES],
] as const)('goes to the Manager without any check (policy %s)', async (policy, files) => {
  bench = await startMergeBench(files, { policy });
  const id = await bench.submit({ title: 'Look for old links' });
  expect(await bench.inState(id, 'review', 'merged', 'needs_owner')).toMatchObject({ state: 'review', headSha: null, mergeSha: null, lastError: null });
  expect(bench.store.read.gateRuns({ taskId: id })).toEqual([]);
  expect(bench.messages('lead')).toHaveLength(1);
  expect(bench.messages('lead')[0]).toMatch(/It changed nothing[^]*Look for old links[^]*nothing was checked[^]*I tested everything[^]*close_task[^]*files that Git ignores/);
  expect(bench.messages('lead')[0]).not.toMatch(/merged into|passed/);

  const base = await bench.base();
  const { review } = bench.merging;
  for (const attempt of [
    () => bench.store.tx(w => review.recommend(w, w.task(id)!, base, '', Date.now())),
    () => bench.store.tx(w => review.approve(w, id, base, Date.now())),
  ]) expect(codeOf(attempt)).toMatch(/^rule_broken: .*close_task/);
  expect(bench.store.read.pendingApprovals({ taskId: id })).toEqual([]);
  expect(bench.task(id).state).toBe('review');
});

it('shows nothing of an earlier result any more, such as a merge whose gates failed', async () => {
  const id = await failedMerge();
  await inFolder(id, 'reset', '--quiet', '--hard', bench.task(id).baseSha!);
  bench.store.tx(w => w.updateTask(id, { flags: [{ kind: 'protected', path: 'x' }] }, Date.now()));
  await bench.resubmit(id);
  expect(await bench.inState(id, 'review', 'merged')).toMatchObject({ state: 'review', headSha: null, mergeSha: null, mergeBaseSha: null, flags: [], lastError: null });
});

it('tells the Manager at the next start about one that still waits for its check', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  const id = await bench.submit({});
  bench.store.tx(w => w.updateTask(id, { lastError: 'The merge was declined' }, Date.now()));
  await bench.reopen();
  expect(await bench.inState(id, 'review', 'needs_owner')).toMatchObject({ state: 'review', lastError: null });
  expect(bench.messages('lead')).toEqual([expect.stringContaining('It changed nothing')]);
});

describe('whose commits are all on the base branch before its merge', () => {
  const expectNotMerged = async (id: Id, head: string): Promise<void> => {
    expect(await bench.inState(id, 'ready', 'merged', 'needs_owner')).toMatchObject({ state: 'ready', headSha: null, baseSha: head, mergeSha: null, mergeBaseSha: null });
    expect(bench.messages(`task:${id}`).at(-1)).toContain('main already has every commit');
    expect(bench.events('merge.finished')).toEqual([]);
    await bench.resubmit(id);
    expect(await bench.inState(id, 'review', 'merged', 'needs_owner')).toMatchObject({ state: 'review', headSha: null });
  };

  it('is not merged when its worker has gone to the latest base', async () => {
    const id = await failedMerge();
    await inFolder(id, 'reset', '--quiet', '--hard', 'main');
    // Stored as the result, as an earlier version did.
    await bench.resubmit(id);
    await expectNotMerged(id, await bench.base());
  });

  it('is not merged either when the owner has done that by hand', async () => {
    bench = await startMergeBench(FILES, { idle: true });
    const id = await bench.submit({ files: { 'mine.txt': 'x' } });
    const head = bench.task(id).headSha!;
    await bench.repoGit('merge', '--quiet', '--ff-only', bench.task(id).branch!);
    await bench.commit({ 'theirs.txt': 'x' });
    await bench.start();
    await expectNotMerged(id, head);
  });
});

describe('found while it merges, as an earlier version left it', () => {
  /** Approved with the commit it started from. `patch`: how far its merge had come. */
  const merging = (id: Id, patch: TaskPatch = {}): void =>
    bench.store.tx(w => {
      const at = Date.now();
      step(w, id, { t: 'gates_passed' }, at, { patch: { headSha: w.task(id)!.baseSha, ...patch } });
      step(w, id, { t: 'merge_approved' }, at);
    });
  const expectSentBack = async (id: Id): Promise<void> => {
    expect(await bench.inState(id, 'ready', 'merged', 'needs_owner')).toMatchObject({ state: 'ready', headSha: null, mergeSha: null, mergeBaseSha: null, correctivePasses: 1 });
    expect(bench.messages(`task:${id}`).join()).toContain('there was nothing to merge');
    expect(bench.events('merge.finished')).toEqual([]);
    expect(bench.store.read.gateRuns({ taskId: id })).toEqual([]);
    // The same result again needs no owner either.
    await bench.resubmit(id);
    expect(await bench.inState(id, 'review', 'merged', 'needs_owner')).toMatchObject({ state: 'review', headSha: null });
  };

  it('goes back to its worker instead of counting as merged', async () => {
    bench = await startMergeBench(FILES, { idle: true });
    const id = await bench.submit({});
    merging(id);
    await bench.commit({ 'theirs.txt': 'x' });
    await bench.start();
    await expectSentBack(id);
  });

  it('starts from the newer base when its merge has moved the branch there', async () => {
    bench = await startMergeBench(FILES, { idle: true });
    const id = await bench.submit({});
    const newer = await bench.commit({ 'theirs.txt': 'x' });
    await bench.git.mergeBaseInto(bench.task(id).worktree!, newer);
    merging(id, { mergeBaseSha: newer, mergeSha: newer });
    await bench.start();
    await expectSentBack(id);
    expect(bench.task(id).baseSha).toBe(newer);
  });

  it('takes back what an interrupted merge has left in the folder', async () => {
    bench = await startMergeBench(FILES, { idle: true });
    const id = await bench.submit({});
    const newer = await bench.commit({ 'theirs.txt': 'x' });
    await inFolder(id, 'checkout', '--quiet', newer, '--', 'theirs.txt');
    merging(id, { mergeBaseSha: newer });
    await bench.start();
    await expectSentBack(id);
    expect(existsSync(path.join(bench.task(id).worktree!, 'theirs.txt'))).toBe(false);
  });

  it('leaves the folder alone when its merge was complete', async () => {
    bench = await startMergeBench(FILES, { idle: true });
    const id = await bench.submit({});
    const newer = await bench.commit({ 'theirs.txt': 'x' });
    await bench.git.mergeBaseInto(bench.task(id).worktree!, newer);
    const file = path.join(bench.task(id).worktree!, 'README.md');
    writeFileSync(file, 'By hand');
    merging(id, { mergeBaseSha: newer, mergeSha: newer });
    await bench.start();
    expect(await bench.inState(id, 'ready', 'merged')).toMatchObject({ state: 'ready', headSha: null });
    expect(readFileSync(file, 'utf8')).toBe('By hand');
  });

  it('keeps commits that have appeared on its branch, for its worker to submit', async () => {
    bench = await startMergeBench(FILES, { idle: true });
    const id = await bench.submit({});
    merging(id);
    const { worktree, branch } = bench.task(id);
    writeFileSync(path.join(worktree!, 'unseen.txt'), 'x');
    const unseen = await bench.git.commitAll(worktree!, 'Unseen', branch!);
    await bench.start();
    expect(await bench.inState(id, 'ready', 'merged')).toMatchObject({ state: 'ready', headSha: unseen, lastError: expect.stringContaining('has changed since') });
    expect(await bench.onBase('unseen.txt')).toBeNull();
  });
});

it('counts for tasks that wait for it and for a merged one', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  const unchanged = await bench.submit({});
  const changing = await bench.submit({ files: { 'new.txt': 'x' } });
  bench.store.tx(w => {
    step(w, unchanged, { t: 'nothing_changed' }, Date.now());
    step(w, unchanged, { t: 'closed', by: 'lead' }, Date.now());
    w.createTask({ id: 'both', projectId: PROJECT, role: 'backend', title: 'Both', brief: 'b', acceptance: 'a', dependsOn: [unchanged, changing], createdAt: Date.now() });
  });
  await bench.start();
  await bench.inState(changing, 'merged');
  expect(bench.messages('lead').at(-1)).toContain('Tasks that waited for it start by themselves.');
});

it('gives the folder of a closed task back at the next start, when the app ended right after closing it', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  // The first in line, so its turn is over when the other folder is gone.
  const dirty = await bench.submit({ leaves: { 'later.txt': 'Written after the last look' } });
  const clean = await bench.submit({});
  bench.store.tx(w => {
    for (const id of [clean, dirty]) {
      step(w, id, { t: 'nothing_changed' }, Date.now());
      step(w, id, { t: 'closed', by: 'lead' }, Date.now());
    }
  });
  expect(bench.task(clean).worktree).not.toBeNull();
  await bench.start();
  await bench.until('the folder to go', () => bench.task(clean).worktree === null);
  expect(await bench.repoGit('branch', '--list', bench.task(clean).branch!)).not.toBe('');
  expect(existsSync(path.join(bench.task(dirty).worktree!, 'later.txt'))).toBe(true);
  expect(bench.events('merge.finished')).toEqual([]);
});
