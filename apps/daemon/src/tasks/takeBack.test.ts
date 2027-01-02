import { afterEach, expect, it, vi } from 'vitest';
import type { Id, MergePolicy, TaskView } from '@orc/contracts';
import type { FakeScript, FakeStep } from '@orc/provider-fake';
import { idle, manager, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: TeamBench;
afterEach(async () => {
  await bench?.stop();
});

const once = (...steps: FakeStep[]): FakeScript => ({ ...worker(...steps), times: 1 });
const start = async (scripts: FakeScript[], policy: MergePolicy = 'auto', gate = 'node --version'): Promise<void> => {
  bench = await startTeam([manager(...idle), ...scripts]);
  await bench.commit({ 'minion.json': JSON.stringify({ gates: [{ name: 'test', run: gate }], protectedPaths: ['secret/**'] }), 'kept.txt': 'one\n' });
  await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: policy } });
};
const takeBack = (id: Id): Promise<TaskView> => bench.browser.call('taskAction', { params: { id }, body: { action: 'take_back' } });
const refused = (id: Id) => bench.browser.ask('taskAction', { params: { id }, body: { action: 'take_back' } });
/** In the owner's own checkout. Null: no such file. */
const shown = (file: string): Promise<string | null> => bench.git('show', `HEAD:${file}`).then(text => text.trim(), () => null);
const away = (since = 0) => bench.browser.call('away', { params: { id: bench.projectId }, query: { since } });

it('takes the changes out again without an agent, keeps later work, and does it once', async () => {
  await start([once(write('secret/first.txt', 'first'), submit()), once(write('second.txt', 'second'), submit())]);
  const first = await bench.addTask({ title: 'The first' });
  await bench.inState(first, 'review');
  expect(await refused(first)).toMatchObject({ status: 409 });
  await bench.browser.call('taskAction', { params: { id: first }, body: { action: 'approve_merge', headSha: bench.task(first).headSha! } });
  await bench.inState(first, 'merged');
  const second = await bench.addTask();
  await bench.inState(second, 'merged');

  const made = await takeBack(first);
  expect(made).toMatchObject({ title: 'Take back: The first', takesBack: first });
  // Also out of a protected folder: the press was the owner's yes.
  expect(await bench.inState(made.id, 'merged')).toMatchObject({ mergeYes: { by: 'owner' } });
  expect(await shown('secret/first.txt')).toBeNull();
  expect(await shown('second.txt')).toBe('second');
  expect(bench.app.store.read.taskDetail(made.id)?.sessions).toEqual([]);
  expect(await refused(first)).toMatchObject({ status: 409 });
  expect(bench.app.store.read.pendingApprovals({ projectId: bench.projectId })).toEqual([]);

  const { items, count } = await away();
  expect(count).toBe(3);
  expect(items.map(({ taskId, kind }) => [taskId, kind])).toEqual([[made.id, 'merged'], [second, 'merged'], [first, 'merged']]);
  expect(items.map(item => item.by)).toEqual(['owner', 'nobody', 'owner']);
  expect((await away(items[0]!.at + 1)).items).toEqual([]);
});

it('asks first when a file is protected now that was not when the work landed', async () => {
  await start([once(write('later.txt', 'x'), submit())]);
  const first = await bench.addTask();
  await bench.inState(first, 'merged');
  await bench.commit({ 'minion.json': JSON.stringify({ gates: [{ name: 'test', run: 'node --version' }], protectedPaths: ['later.txt'] }) });
  const made = await takeBack(first);
  await bench.inState(made.id, 'review');
  expect(bench.task(made.id).flags).toEqual([{ kind: 'protected', path: 'later.txt' }]);
  expect(bench.app.store.read.mergeApproval(made.id, bench.task(made.id).headSha!)).toBeNull();
  expect(await shown('later.txt')).toBe('x');
});

it('gives it to a worker when later work is in the way, whose commit is nobody\'s yes yet', async () => {
  await start([once(write('kept.txt', 'two\n'), submit()), once(write('kept.txt', 'three\n'), submit()), once(write('kept.txt', 'three, without two\n'), submit())]);
  const first = await bench.addTask();
  await bench.inState(first, 'merged');
  await bench.inState(await bench.addTask(), 'merged');
  await bench.browser.call('updateProject', { params: { id: bench.projectId }, body: { mergePolicy: 'manual' } });
  const made = await takeBack(first);
  await bench.inState(made.id, 'review');
  expect(bench.task(made.id).brief).toContain('> kept.txt');
  expect(bench.prompts(/Later work changed the same places/).length).toBeGreaterThan(0);
  expect(await shown('kept.txt')).toBe('three');
});

it('never lands when the checks say no, and a new commit needs a new yes', async () => {
  // The rest needs the file of the first task since it was merged.
  await start([once(write('needed.txt', 'x'), submit()), once(write('repaired.txt', 'x'), submit())], 'manual');
  const first = await bench.addTask();
  await bench.inState(first, 'review');
  await bench.browser.call('taskAction', { params: { id: first }, body: { action: 'approve_merge', headSha: bench.task(first).headSha! } });
  await bench.inState(first, 'merged');
  const gate = "const { existsSync } = require('node:fs'); process.exit(existsSync('needed.txt') || existsSync('repaired.txt') ? 0 : 1)";
  await bench.commit({ 'gate.cjs': gate, 'minion.json': JSON.stringify({ gates: [{ name: 'test', run: 'node gate.cjs' }] }) });
  const made = await takeBack(first);
  await bench.inState(made.id, 'review');
  expect(bench.task(made.id)).toMatchObject({ correctivePasses: 1 });
  expect(await shown('needed.txt')).toBe('x');
});
