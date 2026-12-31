import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { releaseHold } from '../tasks/holds.ts';
import { step } from '../tasks/steps.ts';
import { readIn, type MergeBench } from './testing/merge-bench.ts';
import { duringRound, good, hold, holdsOf, inReview as startRound, roundsOf } from './testing/round-bench.ts';

// Tasks that can't merge now, before a round or in the middle of one, never keep the others.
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

describe('one that has to wait', () => {
  it('for an answer or the owner is left out from the start', async () => {
    const ids = await inReview([good('one'), good('two'), good('three'), good('four')]) as [Id, Id, Id, Id];
    hold(bench, ids[0], 'owner_testing');
    hold(bench, ids[2], 'owner_paused');
    approveAll(ids);
    for (const id of [ids[1], ids[3]]) await bench.inState(id, 'merged');
    expect([bench.task(ids[0]).state, bench.task(ids[2]).state]).toEqual(['merging', 'merging']);
    expect([await bench.onBase('one.txt'), await bench.onBase('three.txt')]).toEqual([null, null]);
    expect(rounds()).toHaveLength(1);

    for (const id of [ids[0], ids[2]]) bench.store.tx(w => holdsOf(bench, id).forEach(({ id: holdId }) => releaseHold(w, holdId, 'owner', Date.now())));
    for (const id of ids) await bench.inState(id, 'merged');
  });

  it.each(['cancelled', 'paused', 'held'] as const)('is taken out of a round when it is %s, and the others land', async how => {
    let stopped: Id;
    const ids = await inReview(
      [good('one'), good('two'), good('three')],
      undefined,
      duringRound(() => {
        if (how === 'paused') expect(bench.merging.pause(stopped)).toBe(true);
        if (how === 'held') hold(bench, stopped, 'owner_testing');
        if (how !== 'cancelled') return;
        bench.store.tx(w => step(w, stopped, { t: 'cancelled' }, Date.now()));
        bench.merging.halt(stopped);
      }),
    ) as [Id, Id, Id];
    stopped = ids[1];
    approveAll(ids);
    for (const id of [ids[0], ids[2]]) await bench.inState(id, 'merged');
    expect(bench.task(stopped)).toMatchObject({ state: how === 'cancelled' ? 'cancelled' : 'merging', mergeRecorded: false });
    expect(await bench.onBase('two.txt')).toBeNull();
    expect(rounds().at(-1)).toBe(await bench.base());
  });

  it('for a file in the checkout of the owner lets the others pass', async () => {
    const ids = await inReview([good('one'), good('two'), good('three')]) as [Id, Id, Id];
    writeFileSync(path.join(bench.repo, 'two.txt'), 'Not committed');
    approveAll(ids);
    for (const id of [ids[0], ids[2]]) await bench.inState(id, 'merged');
    expect(holdsOf(bench, ids[1])).toMatchObject([{ kind: 'base_blocked', reason: expect.stringContaining('two.txt') }]);
    expect(readIn(bench.repo, 'two.txt')).toBe('Not committed');
    rmSync(path.join(bench.repo, 'two.txt'));
    await bench.inState(ids[1], 'merged');
  });
});
