import { existsSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_FILE, type GateStatus, type Id, type MergePolicy, type Sha } from '@orc/contracts';
import { emitTask } from '../tasks/steps.ts';
import { configOf, FILES, GATE, pairMac, PROJECT, startMergeBench, type MergeBench, type RunOptions } from './testing/merge-bench.ts';
import { good } from './testing/round-bench.ts';

// What another computer made, and what it says about a check.
vi.setConfig({ testTimeout: 240_000, hookTimeout: 60_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

const LATE = { ...GATE, beforeReview: false };
/** The result of the gate, as the Mac tells it. Its time is later than any of this computer. */
const saidByMac = (taskId: Id, sha: Sha, status: Exclude<GateStatus, 'running'> = 'passed'): void => {
  pairMac(bench);
  bench.store.tx(w => {
    const [id, at] = [crypto.randomUUID(), Date.now() + 3_600_000];
    const { hash } = w.project(PROJECT)!.config;
    w.startGateRun({ id, taskId, phase: 'verify', gate: 'test', sha, configHash: hash!, startedAt: at, logPath: path.join(bench.dir, 'none.log'), machineId: 'mac' });
    w.finishGateRun(id, { status, exitCode: status === 'passed' ? 0 : 1, at });
  });
};
/** Something about the task has changed, such as the owner's decision to go on here. */
const changed = (id: Id): void => bench.store.tx(w => emitTask(w, id, Date.now()));
const recommend = (id: Id): string => bench.store.tx(w => bench.merging.review.recommend(w, w.task(id)!, w.task(id)!.headSha!, '', Date.now()));
const localRuns = (id: Id) => bench.store.read.gateRuns({ taskId: id }).filter(run => run.machineId === undefined);

describe('a check that passed on another computer', () => {
  it('never lets a commit land', async () => {
    bench = await startMergeBench({ ...FILES, [CONFIG_FILE]: configOf({ gates: [LATE] }) }, { policy: 'manual' });
    const before = await bench.base();
    for (const name of ['broken', 'one']) {
      const id = await bench.submit(good(name));
      const { headSha } = await bench.inState(id, 'review');
      saidByMac(id, headSha!);
      bench.approve(id);
      expect((await bench.inState(id, 'merged', 'ready')).state).toBe(name === 'one' ? 'merged' : 'ready');
      expect(localRuns(id).filter(run => run.gate === 'test').map(run => run.sha)).toEqual([headSha]);
      if (name === 'broken') expect(await bench.base()).toBe(before);
    }
  });

  it.each([false, true])('never lets one of several land (main moved: %s)', async hasMoved => {
    const wrapGates: RunOptions['wrapGates'] = gates => ({
      ...gates,
      run: async (...args) => {
        // About every commit that this round could land.
        for (const { id, stackSha } of bench.store.read.tasks({ states: ['merging'] })) if (stackSha !== null) saidByMac(id, stackSha);
        return gates.run(...args);
      },
    });
    bench = await startMergeBench({ ...FILES, [CONFIG_FILE]: configOf({ gates: [LATE] }) }, { policy: 'manual', wrapGates });
    const ids: Id[] = [];
    for (const name of ['broken', 'one', 'two']) ids.push(await bench.submit(good(name)));
    for (const id of ids) await bench.inState(id, 'review');
    if (hasMoved) await bench.commit({ 'theirs.txt': 'x' });
    const [bad, ...rest] = ids as [Id, Id, Id];
    ids.forEach(bench.approve);
    expect(await bench.inState(bad, 'ready', 'merged')).toMatchObject({ state: 'ready', correctivePasses: 1 });
    for (const id of rest) await bench.inState(id, 'merged');
    expect(await bench.onBase('broken.txt')).toBeNull();
    // What landed was checked here.
    const sha = await bench.base();
    expect(rest.flatMap(localRuns).filter(run => run.sha === sha && run.gate === 'test' && run.status === 'passed')).toHaveLength(1);
  });

  it('can say too late that it failed: the run here decides about the merge', async () => {
    bench = await startMergeBench(FILES, { policy: 'manual' });
    const id = await bench.submit(good('one'));
    const { headSha } = await bench.inState(id, 'review');
    saidByMac(id, headSha!, 'failed');
    bench.approve(id);
    await bench.inState(id, 'merged');
  });
});

describe('work that another computer made', () => {
  const marker = (): string => path.join(bench.dir, 'it-ran');
  /** Submitted before the checks begin. Whoever runs its gate runs its program. */
  const made = async (policy: MergePolicy, gate: object = GATE, machineId: Id | null = 'mac'): Promise<Id> => {
    const files = { ...FILES, 'check.cjs': "if (require('fs').existsSync('program.cjs')) require('./program.cjs');", [CONFIG_FILE]: configOf({ gates: [gate] }) };
    bench = await startMergeBench(files, { policy, idle: true });
    const id = await bench.submit({ title: 'From the Mac', files: { 'program.cjs': `require('fs').writeFileSync(${JSON.stringify(marker())}, '')` } });
    pairMac(bench);
    bench.store.tx(w => {
      w.addTaskMaker(id, 'mac', Date.now());
      w.updateTask(id, { machineId }, Date.now());
    });
    await bench.start();
    return id;
  };
  const waiting = (id: Id) => bench.until('a reason', () => bench.task(id).wait[0]);

  it.each(['manual', 'lead', 'auto'] as const)('runs nothing here before its approval (%s)', async policy => {
    const id = await made(policy);
    expect(await waiting(id)).toMatchObject({ code: 'machine_offline', machineId: 'mac', text: expect.stringContaining('Made on Mac') });
    // The config is known here by then, and with it what the Mac can say.
    saidByMac(id, bench.task(id).headSha!);
    expect(bench.task(id).state).toBe('verifying');
    changed(id);
    await bench.inState(id, 'review');
    const [message] = bench.messages('lead') as [string];
    expect(message).toMatch(/test \(\d+ s, on another computer\)/);
    expect(message).toContain(policy === 'lead' ? 'Your approval starts the merge' : 'Your approval is a recommendation, because it was made on another computer');
    expect([localRuns(id), existsSync(marker())]).toEqual([[], false]);

    expect(recommend(id)).toBe(policy === 'lead' ? 'merging' : 'owner');
    if (policy !== 'lead') {
      await sleep(300);
      expect([bench.task(id).state, existsSync(marker())]).toEqual(['review', false]);
      bench.approve(id);
    }
    await bench.inState(id, 'merged');
    expect(existsSync(marker())).toBe(true);
    expect(localRuns(id).filter(run => run.gate === 'test')).toMatchObject([{ phase: 'merge', status: 'passed' }]);
  });

  it('waits when that computer is gone for good, until the owner goes on here, and still needs the owner for the merge', async () => {
    const id = await made('auto', GATE, null);
    expect(await waiting(id)).toMatchObject({ code: 'machine_lost', machineId: 'mac' });
    bench.merging.kick();
    await sleep(300);
    expect([bench.task(id).state, localRuns(id), existsSync(marker())]).toEqual(['verifying', [], false]);
    // That it waits is no fault, however often it is asked.
    expect(bench.task(id)).toMatchObject({ setbacks: {}, wait: [{ code: 'machine_lost' }] });

    bench.store.tx(w => w.updateTask(id, { fromHelper: false }, Date.now()));
    changed(id);
    expect(await bench.inState(id, 'review', 'merged')).toMatchObject({ state: 'review', wait: [] });
    expect(existsSync(marker())).toBe(true);
    expect(recommend(id)).toBe('owner');
    bench.approve(id);
    await bench.inState(id, 'merged');
  });

  it('waits for nobody when no gate runs before the review', async () => {
    const id = await made('auto', LATE);
    await bench.inState(id, 'review');
    expect(existsSync(marker())).toBe(false);
    expect(recommend(id)).toBe('owner');
  });
});
