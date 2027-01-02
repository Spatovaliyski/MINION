import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, type Id } from '@orc/contracts';
import { configOf, PROJECT, readIn, type MergeBench } from './testing/merge-bench.ts';
import { good, holdsOf, inReview as startRound, roundsOf } from './testing/round-bench.ts';

// Tasks of one round that conflict or that only the owner may let in, and a Git that doesn't do its part.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const inReview = async (...args: Parameters<typeof startRound>): Promise<Id[]> => {
  const round = await startRound(...args);
  bench = round.bench;
  return round.ids;
};
/** In one go, so that they are ready at the same moment. */
const approveAll = (ids: readonly Id[]): void => ids.forEach(bench.approve);
const rounds = (): string[] => roundsOf(bench);

describe('a conflict', () => {
  it('with a task of the same round only costs that round', async () => {
    // The first one fails with b.txt, so in the end nothing is in the way of the second.
    const ids = await inReview([{ files: { 'same.txt': 'first', 'a.txt': 'a' } }, { files: { 'same.txt': 'second' } }, good('three')], { 'b.txt': 'b' }) as [Id, Id, Id];
    approveAll(ids);
    await bench.inState(ids[1], 'merged');
    await bench.inState(ids[2], 'merged');
    expect(await bench.inState(ids[0], 'ready')).toMatchObject({ correctivePasses: 1 });
    expect(bench.task(ids[1]).correctivePasses).toBe(0);
    expect(bench.messages(`task:${ids[1]}`)).toEqual([]);
    expect(await bench.onBase('same.txt')).toBe('second');
  });

  it('with the base branch goes back to the worker, and the others go on', async () => {
    const ids = await inReview([{ files: { 'same.txt': 'mine' } }, good('two'), { files: { 'same.txt': 'too' } }, good('four')], { 'same.txt': 'theirs' }) as [Id, Id, Id, Id];
    approveAll(ids);
    for (const id of [ids[1], ids[3]]) await bench.inState(id, 'merged');
    for (const id of [ids[0], ids[2]]) {
      const task = await bench.inState(id, 'ready');
      expect(task).toMatchObject({ correctivePasses: 0, conflicts: 1, lastError: 'The work conflicts with the latest main in same.txt' });
      expect(readIn(task.worktree!, 'same.txt')).toContain('<<<<<<<');
    }
    expect(rounds()).toHaveLength(1);
  });

  it('with one that has just landed is one with the base branch', async () => {
    const ids = await inReview([{ files: { 'same.txt': 'first' } }, { files: { 'same.txt': 'second' } }, good('three')]) as [Id, Id, Id];
    approveAll(ids);
    await bench.inState(ids[1], 'ready');
    expect([bench.task(ids[0]).state, bench.task(ids[2]).state]).toEqual(['merged', 'merged']);
    expect(rounds()).toHaveLength(1);
  });
});

describe('what needs the owner', () => {
  const approveAsLead = (ids: readonly Id[]): void => bench.store.tx(w => ids.forEach(id => bench.merging.review.recommend(w, w.task(id)!, w.task(id)!.headSha!, 'Fine', Date.now())));

  it('is asked for the task that changes it, and never lands with the others', async () => {
    // Protected only since the approvals.
    const ids = await inReview([good('one'), good('secret'), good('three')], { [CONFIG_FILE]: configOf({ protectedPaths: ['secret.txt'] }) }) as [Id, Id, Id];
    bench.policy('lead');
    approveAsLead(ids);
    for (const id of [ids[0], ids[2]]) await bench.inState(id, 'merged');
    const asked = await bench.until('the question', () => bench.store.read.pendingApprovals({ projectId: PROJECT })[0]);
    expect(asked.taskId).toBe(ids[1]);
    expect(bench.store.read.pendingApprovals({ projectId: PROJECT })).toHaveLength(1);
    expect(ids.map(id => bench.task(id).flags)).toEqual([[], [{ kind: 'protected', path: 'secret.txt' }], []]);
    expect(await bench.onBase('secret.txt')).toBeNull();
    bench.approve(ids[1]);
    await bench.inState(ids[1], 'merged');
  });

  it('is judged by new rules from the moment they are on the base branch', async () => {
    const ids = await inReview([{ title: 'rules', files: { [CONFIG_FILE]: configOf({ protectedPaths: ['secret.txt'] }) } }, good('secret')]) as [Id, Id];
    bench.policy('lead');
    bench.store.tx(w => {
      bench.merging.review.approve(w, ids[0], w.task(ids[0])!.headSha!, Date.now());
      bench.merging.review.recommend(w, w.task(ids[1])!, w.task(ids[1])!.headSha!, 'Fine', Date.now());
    });
    await bench.inState(ids[0], 'merged');
    expect((await bench.until('the question', () => bench.store.read.pendingApprovals({ projectId: PROJECT })[0])).taskId).toBe(ids[1]);
    expect(await bench.onBase('secret.txt')).toBeNull();
  });
});

it('goes on with single tasks when Git can not put them on top of each other', async () => {
  const ids = await inReview([good('one'), good('two')], undefined, { wrapGit: git => ({ ...git, mergeCommits: async () => Promise.reject(new Error('unknown option')) }) });
  approveAll(ids);
  for (const id of ids) await bench.inState(id, 'merged');
  expect(rounds()).toHaveLength(2);
});

it('lands all of them later when the base branch could not be moved', async () => {
  let isBroken = true;
  const ids = await inReview([good('one'), good('two')], undefined, {
    wrapGit: git => ({ ...git, fastForward: async (...args) => (isBroken ? Promise.reject(new Error('no')) : git.fastForward(...args)) }),
  }) as [Id, Id];
  approveAll(ids);
  await bench.until('the holds', () => ids.every(id => holdsOf(bench, id).length === 1));
  isBroken = false;
  // "Merge again" on one of them.
  bench.store.tx(w => bench.merging.retry(w, ids[1], Date.now()));
  for (const id of ids) await bench.inState(id, 'merged');
  expect(rounds()).toHaveLength(1);
});
