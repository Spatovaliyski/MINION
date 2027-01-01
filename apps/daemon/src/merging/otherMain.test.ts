import { existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id, MainState } from '@orc/contracts';
import { FILES, pairMac, PROJECT, startMergeBench, type MergeBench } from './testing/merge-bench.ts';
import { duringRound, good, holdsOf, inReview } from './testing/round-bench.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const recommend = (id: Id): string => bench.store.tx(w => bench.merging.review.recommend(w, w.task(id)!, w.task(id)!.headSha!, '', Date.now()));
const codeOf = (job: () => unknown): string | null => {
  try {
    job();
    return null;
  } catch (error) {
    return (error as { code: string }).code;
  }
};

describe('a project that another computer decides about', () => {
  const setMain = (state: MainState): void => {
    pairMac(bench);
    bench.store.tx(w => w.setProjectMain(PROJECT, { state, machineId: state === 'here' ? null : 'mac', epoch: w.project(PROJECT)!.mainEpoch }));
  };

  it.each(['elsewhere', 'arrived', 'conflict'] as const)('refuses every decision about its checks and merges (%s)', async state => {
    bench = await startMergeBench(FILES, { policy: 'manual' });
    const id = await bench.submit(good('one'));
    const { headSha } = await bench.inState(id, 'review');
    expect(recommend(id)).toBe('owner');
    const [approval] = bench.store.read.pendingApprovals({ taskId: id });
    setMain(state);
    const before = bench.store.read.latestSeq();
    const { review } = bench.merging;
    for (const attempt of [
      () => bench.approve(id),
      () => recommend(id),
      () => bench.store.tx(w => review.requestChanges(w, id, 'owner', 'x', Date.now())),
      () => review.decide(undefined)({ params: { id: approval!.id }, query: {}, body: { decision: 'allow', headSha } } as never, {} as never),
      () => bench.store.tx(w => bench.merging.retry(w, id, Date.now())),
      () => bench.merging.pause(id),
    ]) expect(codeOf(attempt)).toBe('rule_broken');
    expect(bench.store.read.latestSeq()).toBe(before);
    setMain('here');
    bench.approve(id);
    await bench.inState(id, 'merged');
  });

  it.each(['moving', 'elsewhere'] as const)('begins no check and no merge, and goes on when it is back (%s)', async state => {
    bench = await startMergeBench(FILES, { policy: 'manual' });
    const approved = await bench.submit(good('one'));
    await bench.inState(approved, 'review');
    const before = await bench.base();
    bench.approve(approved);
    // In the same moment, before the next look.
    setMain(state);
    const submitted = await bench.submit(good('two'));
    bench.merging.kick();
    await sleep(300);
    expect([approved, submitted].map(id => bench.task(id).state)).toEqual(['merging', 'verifying']);
    expect(bench.store.read.gateRuns({ taskId: submitted })).toEqual([]);
    expect(await bench.base()).toBe(before);
    // While it only moves, both say so. Later nothing may be written here.
    const why = state === 'moving' ? [{ code: 'handover', text: 'This project is moving to Mac' }] : [];
    for (const id of [approved, submitted]) expect(bench.task(id)).toMatchObject({ wait: why, setbacks: {} });
    setMain('here');
    bench.merging.kick();
    await bench.inState(approved, 'merged');
    await bench.inState(submitted, 'review');
  });

  it.each([['alone', ['one']], ['with others', ['one', 'two']]] as const)('lands nothing when it leaves during the last check (%s)', async (_, names) => {
    const round = await inReview(names.map(good), undefined, duringRound(() => setMain('elsewhere')));
    bench = round.bench;
    const before = await bench.base();
    round.ids.forEach(bench.approve);
    await bench.until('the end of the check', () => bench.store.read.gateRuns({ taskId: round.ids.at(-1)! }).some(run => run.phase === 'merge' && run.gate === 'test' && run.status !== 'running'));
    await sleep(300);
    expect(round.ids.map(id => [bench.task(id).state, bench.task(id).mergeRecorded])).toEqual(names.map(() => ['merging', false]));
    expect(await bench.base()).toBe(before);
    for (const id of round.ids) expect([bench.task(id).setbacks, holdsOf(bench, id)]).toEqual([{}, []]);
    setMain('here');
    bench.merging.kick();
    for (const id of round.ids) await bench.inState(id, 'merged');
  });

  it('keeps its blocked merges and its folders until it is back, also over a restart', async () => {
    let ahead = 0;
    const clock = (): number => Date.now() + ahead;
    bench = await startMergeBench(FILES, { policy: 'manual', clock });
    const inTheWay = path.join(bench.repo, 'one.txt');
    writeFileSync(inTheWay, 'mine');
    const id = await bench.submit(good('one'));
    await bench.inState(id, 'review');
    bench.approve(id);
    await bench.until('the block', () => holdsOf(bench, id).some(hold => hold.kind === 'base_blocked'));
    setMain('elsewhere');
    rmSync(inTheWay);
    // Its checkout would be looked at with the next round of the timer, which is every 5 s.
    ahead = 10_000;
    await sleep(5_500);
    expect(holdsOf(bench, id)).toHaveLength(1);
    await bench.reopen({ clock });
    await sleep(300);
    expect(holdsOf(bench, id)).toHaveLength(1);

    // It leaves again in the very moment of the landing.
    const unsubscribe = bench.store.subscribe(events => {
      if (events.some(({ type }) => type === 'merge.finished')) setMain('elsewhere');
    });
    setMain('here');
    await bench.inState(id, 'merged');
    unsubscribe();
    await sleep(2_500);
    const { worktree } = bench.task(id);
    expect(worktree !== null && existsSync(worktree)).toBe(true);
    setMain('here');
    await bench.until('the folder to go', () => bench.task(id).worktree === null);
  });
});
