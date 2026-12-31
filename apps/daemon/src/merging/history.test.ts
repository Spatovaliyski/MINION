import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { HoldRecord, Id } from '@orc/contracts';
import { step } from '../tasks/steps.ts';
import { FILES, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// The base branch belongs to the owner, who can do anything with it at any moment.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const holdOf = (id: Id): HoldRecord | undefined => bench.store.read.activeHolds({ taskId: id }, Date.now())[0];

it('does not bring a merge back that the owner has just undone', async () => {
  let isUndone = false;
  bench = await startMergeBench(FILES, {
    idle: true,
    wrapGates: gates => ({
      ...gates,
      run: async (...args) => {
        // The second task has been merged with the first one by now.
        if (!isUndone && bench.events('merge.finished').length === 1 && bench.store.read.gateRun(args[1].gateRunId)?.phase === 'merge') {
          isUndone = true;
          await bench.repoGit('reset', '--quiet', '--hard', 'HEAD~1');
        }
        return gates.run(...args);
      },
    }),
  });
  const ids = [await bench.submit({ title: 'One', files: { 'one.txt': 'x' } }), await bench.submit({ title: 'Two', files: { 'two.txt': 'x' } })] as [Id, Id];
  await bench.start();
  const stopped = await bench.until('the second one to stop', () => ids.map(bench.task).find(({ state }) => state === 'needs_owner'));
  expect(isUndone).toBe(true);
  expect(stopped.lastError).toMatch(/^main no longer contains commits that this work was made on top of: [0-9a-f]{8} "(One|Two)"\. Merging it would bring them back/);
  expect([await bench.onBase('one.txt'), await bench.onBase('two.txt')]).toEqual([null, null]);
});

it('asks only once whether commits may come back', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  await bench.commit({ 'dropped.txt': 'x' });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.repoGit('reset', '--quiet', '--hard', 'HEAD~1');
  await bench.start();
  expect(await bench.inState(id, 'needs_owner', 'merged')).toMatchObject({ state: 'needs_owner', correctivePasses: 0 });
  bench.store.tx(w => step(w, id, { t: 'owner_answered' }, Date.now()));
  await bench.resubmit(id);
  await bench.inState(id, 'merged');
});

it('does not ask when the owner has only rebased', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  await bench.repoGit('branch', 'upstream');
  await bench.commit({ 'local.txt': 'x' });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.repoGit('checkout', '--quiet', 'upstream');
  await bench.commit({ 'upstream.txt': 'x' });
  await bench.repoGit('checkout', '--quiet', 'main');
  await bench.repoGit('rebase', '--quiet', 'upstream');
  await bench.start();
  await bench.inState(id, 'merged');
});

it('waits for a rebase of the owner, whatever else lies in the checkout', async () => {
  bench = await startMergeBench(FILES, { idle: true });
  await bench.commit({ 'same.txt': 'one' });
  await bench.repoGit('checkout', '--quiet', '-b', 'other');
  await bench.commit({ 'same.txt': 'two' });
  await bench.repoGit('checkout', '--quiet', 'main');
  await bench.commit({ 'same.txt': 'three' });
  // Stays there for good, and is in nobody's way.
  writeFileSync(path.join(bench.repo, 'notes.txt'), 'Mine');
  await expect(bench.repoGit('rebase', 'other')).rejects.toThrow();
  await bench.start();
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  expect((await bench.until('the hold', () => holdOf(id))).reason).toMatch(/^A rebase or merge is unfinished in /);
  await bench.repoGit('rebase', '--abort');
  await bench.inState(id, 'merged');
  expect(await bench.repoGit('status', '--porcelain')).toBe('?? notes.txt');
});

it('says so when nobody can tell whether the work has landed, and finds out later', async () => {
  let isRenamed = false;
  bench = await startMergeBench(FILES, {
    wrapGit: git => ({
      ...git,
      fastForward: async (...args) => {
        if (!isRenamed) await bench.repoGit('branch', '--move', 'main', 'trunk');
        isRenamed = true;
        return git.fastForward(...args);
      },
    }),
  });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  expect((await bench.until('the hold', () => holdOf(id))).reason).toMatch(/^Nobody can tell whether this work has reached main\. There is no branch main\. The next look is at /);
  expect(bench.task(id)).toMatchObject({ state: 'merging', mergeRecorded: true });
  await bench.repoGit('branch', '--move', 'trunk', 'main');
  bench.store.tx(w => bench.merging.retry(w, id, Date.now()));
  await bench.inState(id, 'merged');
});
