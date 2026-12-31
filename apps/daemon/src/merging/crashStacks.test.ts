import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { crashAt, expectNothingLeft } from './testing/crashing.ts';
import { FILES, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// As crash.test.ts, with several tasks that merge together.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

/** Tasks that are all approved, while the owner has committed something else. */
const prepareSeveral = async (files: Record<string, string>[], theirs: Record<string, string>): Promise<Id[]> => {
  bench = await startMergeBench(FILES, { policy: 'manual' });
  const ids: Id[] = [];
  for (const mine of files) ids.push(await bench.submit({ files: mine }));
  for (const id of ids) await bench.inState(id, 'review');
  await bench.commit(theirs);
  await bench.merging.stop();
  ids.forEach(bench.approve);
  await bench.close();
  return ids;
};

it.each([
  // The first one is merged in its folder, the others on top of it. Then the stack is stored.
  'git merge',
  'git commit-tree',
  'git commit-tree#2',
  'tx task.updated, task.updated, task.updated',
  'tx merge gate.started checkout and setup',
  'tx merge gate.finished test',
  'tx merge_recorded, merge_recorded, merge_recorded',
  // Of the base branch, before anything says so.
  'git merge#2',
  `tx ${Array(3).fill('merged, project.updated, merge.finished, message.created').join(', ')}`,
])('merges each of three tasks once, after a crash at: %s', async moment => {
  const ids = await prepareSeveral([{ '1.txt': '1' }, { '2.txt': '2' }, { '3.txt': '3' }], { 'theirs.txt': 'x' });
  await crashAt(bench, moment);
  await bench.reopen();
  for (const id of ids) await bench.inState(id, 'merged');
  await bench.until('the folders to go', () => ids.every(id => bench.task(id).worktree === null));
  expect(bench.events('merge.finished').map(event => event.payload.taskId)).toEqual(ids);
  expect(await bench.base()).toBe(bench.task(ids[2]!).mergeSha);
  // The first commit, the owner's, and one and its merge for each task.
  expect(await bench.repoGit('rev-list', '--count', 'main')).toBe('8');
  const checked = bench.events('gate.finished').map(event => event.payload.run).filter(run => run.phase === 'merge' && run.gate === 'test' && run.status === 'passed');
  expect(checked.map(run => run.sha)).toContain(await bench.base());
  await expectNothingLeft(bench);
});

it.each(['tx merge gate.finished test', 'tx merge gate.finished test#2', 'tx gates_failed, message.created'])('finds the one that fails after a crash at: %s', async moment => {
  const ids = await prepareSeveral([{ '1.txt': '1' }, { 'a.txt': 'a' }, { '3.txt': '3' }], { 'b.txt': 'b' });
  const [first, bad, last] = ids as [Id, Id, Id];
  await crashAt(bench, moment);
  await bench.reopen();
  for (const id of [first, last]) expect(await bench.inState(id, 'merged')).toMatchObject({ correctivePasses: 0 });
  expect(await bench.inState(bad, 'ready')).toMatchObject({ correctivePasses: 1 });
  expect(bench.messages(`task:${bad}`)).toHaveLength(1);
  expect(await bench.onBase('a.txt')).toBeNull();
  await expectNothingLeft(bench);
});
