import { afterEach, expect, it, vi } from 'vitest';
import { leftCheckFolders, PROJECT, readIn, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// Real Git and real commands, which take long on a busy computer.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

it('checks a task, merges it into the base branch and cleans up', async () => {
  bench = await startMergeBench();
  const id = await bench.submit({ files: { 'new.txt': 'New\n' } });
  const task = await bench.inState(id, 'merged');
  expect(await bench.onBase('new.txt')).toBe('New\n');
  // The owner's checkout is on this branch, so its files follow.
  expect(readIn(bench.repo, 'new.txt')).toBe('New\n');
  expect(await bench.repoGit('status', '--porcelain')).toBe('');
  expect(bench.events('merge.finished').map(event => event.payload)).toEqual([{ taskId: id, sha: task.mergeSha, baseSha: task.mergeBaseSha }]);
  expect(bench.events('gate.finished').map(({ payload: { run } }) => [run.gate, run.phase, run.status])).toEqual([
    ['checkout and setup', 'verify', 'passed'],
    // Nothing else had been merged, so the merge result is the commit that was checked already.
    ['test', 'verify', 'passed'],
  ]);
  expect(bench.messages('lead')).toEqual([expect.stringContaining('was merged into main')]);
  await bench.until('the folders to go', () => bench.task(id).worktree === null);
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
  expect(bench.store.read.project(PROJECT)?.config.gates).toEqual(['test']);
});
