import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CONFIG_FILE, type Sha } from '@orc/contracts';
import { configOf, FILES, leftCheckFolders, startMergeBench, type MergeBench } from './testing/merge-bench.ts';

// What goes wrong on a real computer: the clock, the disk, bad timing and very long output.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: MergeBench;
afterEach(async () => {
  await bench?.dispose();
});

it('lets the newest result count when the clock is set back', async () => {
  const DAY = 24 * 3_600_000;
  let back = 0;
  bench = await startMergeBench(FILES, { idle: true, clock: () => Date.now() - back });
  const flaky = path.join(bench.dir, 'flaky');
  writeFileSync(flaky, '');
  await bench.commit({ 'check.cjs': `process.exit(require('fs').existsSync(${JSON.stringify(flaky)}) ? 1 : 0)` });
  await bench.start();
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.inState(id, 'ready');
  rmSync(flaky);
  back = DAY;
  await bench.resubmit(id);
  await bench.inState(id, 'merged');
  expect(bench.store.read.gateRuns({ taskId: id }).filter(run => run.gate === 'test').map(run => run.status)).toEqual(['failed', 'passed']);
});

it('gets its slot and folder back when the end of a check could not be stored', async () => {
  let failures = 0;
  let hasFailed = false;
  bench = await startMergeBench(FILES, {
    limits: () => ({ leadSlots: 1, workerSlots: 1, resourceBlock: null }),
    wrapStore: store => ({
      ...store,
      tx: change => {
        if (failures === 0) return store.tx(change);
        failures--;
        throw new Error('database or disk is full');
      },
    }),
    wrapGates: gates => ({
      ...gates,
      run: async (...args) => {
        const result = await gates.run(...args);
        // Both the result of the gate and the attempt to end the run without one.
        if (!hasFailed) failures = 2;
        hasFailed = true;
        return result;
      },
    }),
  });
  const id = await bench.submit({ files: { 'one.txt': 'x' } });
  await bench.inState(id, 'needs_owner');
  await bench.inState(await bench.submit({ files: { 'two.txt': 'x' } }), 'merged');
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
});

it('deletes a check folder although its note was damaged', async () => {
  let isDamaged = false;
  bench = await startMergeBench(FILES, {
    wrapGates: gates => ({
      ...gates,
      run: async (...args) => {
        const notes = path.join(bench.dir, 'data', 'checks');
        if (!isDamaged) for (const name of readdirSync(notes)) writeFileSync(path.join(notes, name), '');
        isDamaged = true;
        return gates.run(...args);
      },
    }),
  });
  await bench.inState(await bench.submit({ files: { 'new.txt': 'x' } }), 'merged');
  await expect.poll(() => leftCheckFolders(bench), { timeout: 60_000 }).toEqual([]);
});

it('makes a new folder when the old one is given back at the moment of the approval', async () => {
  bench = await startMergeBench(FILES, { policy: 'manual' });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  const { worktree } = await bench.inState(id, 'review');
  await bench.commit({ 'theirs.txt': 'x' });
  const removed = bench.git.removeWorktree(bench.repo, worktree!);
  bench.approve(id);
  await removed;
  bench.store.tx(w => w.updateTask(id, { worktree: null }, Date.now()));
  expect(await bench.inState(id, 'merged', 'needs_owner', 'ready')).toMatchObject({ state: 'merged' });
});

it('sends a worker no more output than it can read', async () => {
  const gates = Array.from({ length: 5 }, (_, i) => ({ name: `gate-${i}`, run: 'node check.cjs' }));
  bench = await startMergeBench({ ...FILES, 'check.cjs': `for (let i = 0; i < 200; i++) console.log('x'.repeat(1900)); console.log('The reason'); process.exitCode = 1;`, [CONFIG_FILE]: configOf({ gates }) });
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  await bench.inState(id, 'ready');
  const [message] = bench.messages(`task:${id}`) as [string];
  expect(message.length).toBeLessThan(45_000);
  expect(message.match(/The reason/g)).toHaveLength(5);
});

it('tells the Manager the truth about a commit that the owner has declined before', async () => {
  bench = await startMergeBench(FILES, { policy: 'lead' });
  const { review } = bench.merging;
  const id = await bench.submit({ files: { 'new.txt': 'x' } });
  const headSha = (await bench.inState(id, 'review')).headSha as Sha;
  bench.store.tx(w => review.ask(w, w.task(id)!, headSha, Date.now()));
  const [approval] = bench.store.read.pendingApprovals({ taskId: id });
  void review.decide(undefined)({ params: { id: approval!.id }, query: {}, body: { decision: 'deny', headSha } } as never, {} as never);
  bench.store.tx(w => review.requestChanges(w, id, 'lead', 'Look again', Date.now()));
  // Its worker sees nothing to change.
  await bench.resubmit(id);
  await bench.inState(id, 'review');
  const message = bench.messages('lead').at(-1);
  expect(message).toContain("The owner has declined this very commit, so you can't approve it");
  expect(message).not.toContain('approve_task');
  // The pages learn it as well, the first time and now.
  const shown = bench.events('task.updated').map(event => event.payload.task).filter(task => task.id === id && task.state === 'review');
  expect(shown.map(task => task.lastError)).toEqual(['The merge was declined', 'The merge was declined']);
});
