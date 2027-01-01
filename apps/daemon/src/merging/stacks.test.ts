import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import type { MergeBench } from './testing/merge-bench.ts';
import { duringRound, good, inReview as startRound, roundsOf } from './testing/round-bench.ts';

// Several approved tasks at once, with real Git and real commands.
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
const mergedOrder = (): Id[] => bench.events('merge.finished').map(event => event.payload.taskId);

describe('several tasks that are ready', () => {
  it('land after one round, each with a merge of its own, on the commit that was checked', async () => {
    const ids = await inReview([good('one'), good('two'), good('three')]);
    const before = await bench.base();
    approveAll(ids);
    for (const id of ids) await bench.inState(id, 'merged');
    expect(rounds()).toEqual([await bench.base()]);
    expect(mergedOrder()).toEqual(ids);
    let below = before;
    for (const id of ids) {
      const { headSha, mergeSha, mergeBaseSha, correctivePasses, stackSha } = bench.task(id);
      expect({ mergeBaseSha, correctivePasses, stackSha }).toEqual({ mergeBaseSha: below, correctivePasses: 0, stackSha: null });
      expect(await bench.repoGit('log', '-1', '--format=%P', mergeSha!)).toBe(`${headSha} ${below}`);
      below = mergeSha!;
    }
    expect(below).toBe(await bench.base());
    // The base branch moved once.
    expect(await bench.repoGit('rev-parse', 'main@{1}')).toBe(before);
    expect(await bench.repoGit('status', '--porcelain')).toBe('');
    await bench.until('the folders to go', () => ids.every(id => bench.task(id).worktree === null));
  });

  it('need no more than the rounds of a single task when there is only one', async () => {
    const [id] = await inReview([good('one')]) as [Id];
    bench.approve(id);
    await bench.inState(id, 'merged');
    expect(rounds()).toEqual([await bench.base()]);
    // Already on top of the base branch, so its first check counts.
    const next = await bench.submit(good('two'));
    await bench.inState(next, 'review');
    bench.approve(next);
    await bench.inState(next, 'merged');
    expect(rounds()).toHaveLength(1);
  });

  it('take the next round when they get ready during one', async () => {
    let late: Id;
    const ids = await inReview([good('one'), good('two'), good('late')], undefined, duringRound(() => bench.approve(late)));
    late = ids.pop()!;
    approveAll(ids);
    await bench.inState(late, 'merged');
    expect(mergedOrder()).toEqual([...ids, late]);
    expect(rounds()).toHaveLength(2);
  });

  it('are checked again when somebody else moves the base branch', async () => {
    const ids = await inReview([good('one'), good('two')], undefined, duringRound(() => bench.commit({ 'later.txt': 'x' })));
    approveAll(ids);
    for (const id of ids) await bench.inState(id, 'merged');
    expect(rounds()).toHaveLength(2);
    expect(rounds()[1]).toBe(await bench.base());
    expect(await bench.onBase('later.txt')).toBe('x');
    expect(ids.map(id => bench.task(id).correctivePasses)).toEqual([0, 0]);
  });
});

describe('one that fails', () => {
  // b.txt is on the base branch by then, so the one with a.txt fails, and only after its merge.
  it.each([0, 1, 2])('is the only one that goes back, at place %i', async place => {
    const inputs = [good('one'), good('two')];
    inputs.splice(place, 0, good('a'));
    const ids = await inReview(inputs, { 'b.txt': 'b' });
    const [bad] = ids.splice(place, 1) as [Id];
    approveAll(ids.toSpliced(place, 0, bad));
    for (const id of ids) await bench.inState(id, 'merged');
    const task = await bench.inState(bad, 'ready');
    expect(task).toMatchObject({ correctivePasses: 1, lastError: 'The check "test" failed after the merge with the latest main' });
    expect(bench.messages(`task:${bad}`)).toHaveLength(1);
    expect(ids.map(id => bench.task(id).correctivePasses)).toEqual([0, 0]);
    expect(await bench.onBase('a.txt')).toBeNull();
    expect(rounds().length).toBeLessThanOrEqual(4);

    // Its worker finds its own work and the base branch, and nothing that has not landed.
    const own = await bench.repoGit('rev-list', '--no-merges', `main..${task.branch}`);
    expect(own).toBe(task.headSha);
    await bench.resubmit(bad, { 'a.txt': null, 'c.txt': 'c' });
    await bench.inState(bad, 'review');
    bench.approve(bad);
    await bench.inState(bad, 'merged');
  });

  it('is known when two fail only together', async () => {
    const ids = await inReview([good('a'), good('b')]) as [Id, Id];
    approveAll(ids);
    await bench.inState(ids[0], 'merged');
    expect(await bench.inState(ids[1], 'ready')).toMatchObject({ correctivePasses: 1 });
    // Both together, and the first one alone. That the second fails on top of it was known by then.
    expect(rounds()).toHaveLength(2);
  });
});
