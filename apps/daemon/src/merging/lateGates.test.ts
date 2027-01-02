import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, saysChecksFailed, type GatePhase, type Id, type MergePolicy } from '@orc/contracts';
import { configOf, FILES, GATE, startMergeBench, type MergeBench } from './testing/merge-bench.ts';
import { good } from './testing/round-bench.ts';

// Gates that run only before the merge (`beforeReview: false`), with real Git and real commands.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const QUICK = { name: 'quick', run: 'node --version' };
/** `test` fails with broken.txt, and with a.txt and b.txt together. */
const LATE = { ...GATE, beforeReview: false };
const start = async (policy: MergePolicy, gates: object[] = [QUICK, LATE]): Promise<void> => {
  bench = await startMergeBench({ ...FILES, [CONFIG_FILE]: configOf({ gates }) }, { policy });
};
const ran = (id: Id, phase: GatePhase): string[] => bench.store.read.gateRuns({ taskId: id, phase }).map(run => run.gate).filter(gate => gate !== 'checkout and setup');
/** Gates that have passed on the very commit that the base branch is at. */
const provenOnBase = async (ids: readonly Id[]): Promise<string[]> => {
  const sha = await bench.base();
  return ids.flatMap(id => bench.store.read.gateRuns({ taskId: id, sha })).filter(run => run.status === 'passed' && run.gate !== 'checkout and setup').map(run => run.gate);
};
/** The Manager's yes. Unlike the owner's, it doesn't count again for the same commit. */
const recommend = (id: Id): string => bench.store.tx(w => bench.merging.review.recommend(w, w.task(id)!, w.task(id)!.headSha!, '', Date.now()));
const submitAll = async (names: string[]): Promise<Id[]> => {
  const ids: Id[] = [];
  for (const name of names) ids.push(await bench.submit(good(name)));
  for (const id of ids) await bench.inState(id, 'review');
  return ids;
};

describe('a gate that runs only before the merge', () => {
  it('is named as open in the review, and runs on the commit that lands although main has not moved', async () => {
    await start('manual');
    const [id] = (await submitAll(['one'])) as [Id];
    expect(ran(id, 'verify')).toEqual(['quick']);
    const [message] = bench.asked() as [string];
    expect(message).toMatch(/Gates passed on this commit: quick \(\d+ s\)\. Not run on it yet: test\. All gates run before the merge/);

    const { headSha } = bench.task(id);
    bench.approve(id);
    await bench.inState(id, 'merged');
    expect(await bench.base()).toBe(headSha);
    expect(ran(id, 'merge')).toEqual(['quick', 'test']);
    expect(await provenOnBase([id])).toEqual(expect.arrayContaining(['quick', 'test']));
  });

  it('keeps a commit out that has passed only the quick ones, and its worker learns why', async () => {
    await start('lead');
    const before = await bench.base();
    const [id] = (await submitAll(['broken'])) as [Id];
    recommend(id);
    const reason = 'The check "test" failed in the last run before the merge, together with the latest main. Nothing was merged';
    expect(await bench.inState(id, 'ready')).toMatchObject({ correctivePasses: 1, lastError: reason });
    // The board knows it by these words.
    expect(saysChecksFailed(reason)).toBe(true);
    expect(await bench.base()).toBe(before);
    expect(bench.messages(`task:${id}`)).toEqual([expect.stringContaining('broken.txt must not exist')]);

    // The same commit again is not new, and the review says what is known about it.
    await bench.resubmit(id);
    await bench.inState(id, 'review');
    expect(bench.asked().at(-1)).toMatch(/passed on this commit: quick .*Failed on it earlier: test\./);
    recommend(id);
    expect(await bench.inState(id, 'ready')).toMatchObject({ correctivePasses: 2 });
    expect(await bench.base()).toBe(before);

    await bench.resubmit(id, { 'broken.txt': null, 'fixed.txt': 'x' });
    await bench.inState(id, 'review');
    recommend(id);
    await bench.inState(id, 'merged');
    expect(await provenOnBase([id])).toEqual(expect.arrayContaining(['quick', 'test']));
  });

  it('runs on the merge result when main has moved', async () => {
    await start('manual');
    const [good, bad] = (await submitAll(['one', 'a'])) as [Id, Id];
    await bench.commit({ 'b.txt': 'b' });
    bench.approve(good);
    await bench.inState(good, 'merged');
    expect(bench.task(good).mergeSha).not.toBe(bench.task(good).headSha);
    expect(await provenOnBase([good])).toEqual(['quick', 'test']);
    bench.approve(bad);
    await bench.inState(bad, 'ready');
    expect(await bench.onBase('a.txt')).toBeNull();
  });

  // Without a move, the lowest of the stack is a commit that the review has already seen pass.
  it.each([false, true])('runs for several tasks in one go, and finds the one that fails (main moved: %s)', async hasMoved => {
    await start('manual');
    const ids = await submitAll(['broken', 'one', 'two']);
    if (hasMoved) await bench.commit({ 'theirs.txt': 'x' });
    const [bad, ...rest] = ids as [Id, Id, Id];
    ids.forEach(bench.approve);
    for (const id of rest) await bench.inState(id, 'merged');
    expect(await bench.inState(bad, 'ready')).toMatchObject({ correctivePasses: 1 });
    expect(rest.map(id => bench.task(id).correctivePasses)).toEqual([0, 0]);
    expect(await bench.onBase('broken.txt')).toBeNull();
    expect(await provenOnBase(rest)).toEqual(['quick', 'test']);
  });

  it('lands several good ones after one run of all gates', async () => {
    await start('manual');
    const ids = await submitAll(['one', 'two']);
    ids.forEach(bench.approve);
    for (const id of ids) await bench.inState(id, 'merged');
    expect(ids.flatMap(id => ran(id, 'merge'))).toEqual(['quick', 'test']);
    expect(await provenOnBase(ids)).toEqual(['quick', 'test']);
  });
});

describe('a project in which no gate runs before the review', () => {
  it('goes to the review at once, which says so, and is still checked before the merge', async () => {
    await start('lead', [LATE]);
    const [id] = (await submitAll(['one'])) as [Id];
    expect(bench.store.read.gateRuns({ taskId: id })).toEqual([]);
    expect(bench.asked()).toEqual([expect.stringContaining('No gate has passed on this commit. Not run on it yet: test.')]);
    // The Manager may approve: unlike in a project without gates, something is going to check it.
    expect(recommend(id)).toBe('merging');
    await bench.inState(id, 'merged');
    expect(await provenOnBase([id])).toEqual(['test']);
  });

  it('merges by itself only what passes', async () => {
    await start('auto', [LATE]);
    const bad = await bench.submit(good('broken'));
    await bench.inState(bad, 'ready');
    expect(await bench.onBase('broken.txt')).toBeNull();
    const fine = await bench.submit(good('one'));
    await bench.inState(fine, 'merged');
    expect(await provenOnBase([fine])).toEqual(['test']);
  });
});
