import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { newKey, testPlatform } from '../testing/bench.ts';
import { runGit } from '../testing/git.ts';
import { idle, manager, startTeam, submit, worker, write, type TeamBench } from '../testing/team-bench.ts';

vi.setConfig({ testTimeout: 240_000, hookTimeout: 90_000 });

let bench: TeamBench;
let bare: string;
afterEach(async () => {
  await bench?.stop();
});

/** A bare repository beside the project's is the remote. */
const addRemote = async () => {
  bare = path.join(bench.dir, 'remote.git');
  mkdirSync(bare);
  await runGit(testPlatform(bench.dir), bare, 'init', '--quiet', '--bare', '-b', 'main');
  await bench.git('remote', 'add', 'origin', bare);
  await bench.git('push', '--quiet', '-u', 'origin', 'main');
};
const there = () => runGit(testPlatform(bench.dir), bare, 'rev-parse', 'main');
const here = () => bench.git('rev-parse', 'main');
const talk = (to: string) => bench.browser.call('sendMessage', { params: { id: bench.projectId }, body: { idempotencyKey: newKey(), to: to as 'lead', body: 'Go', mode: 'queue' } });
const atWork = async (find: () => { id: Id } | null): Promise<Id> => {
  const { id } = await bench.until('a session', find);
  await bench.until('its agent', () => bench.app.store.read.runningTurn(id) && bench.events('turn.text').some(event => event.sessionId === id));
  return id;
};
const lead = async () => {
  await talk('lead');
  return atWork(() => bench.app.store.read.openLeadSession(bench.projectId));
};
const request = () => bench.app.store.read.pendingApprovals({ projectId: bench.projectId }).find(({ detail }) => detail.kind === 'push');
const act = (id: Id, body: object) => bench.browser.ask('taskAction', { params: { id }, body: body as never });

it('lets only the Manager ask, and no agent answer, allow or switch it on', async () => {
  bench = await startTeam([manager(...idle), worker(...idle), { name: 'adviser', match: { role: 'adviser' }, steps: idle }]);
  await addRemote();
  const [change, report] = [await bench.addTask(), await bench.addTask({ role: 'frontend', kind: 'report' })];
  await bench.commit({ 'own.txt': 'x' });
  const before = await there();
  const { read } = bench.app.store;
  await talk('role:backend');
  const others = [await atWork(() => read.openTaskSession(change)), await atWork(() => read.openTaskSession(report)), await atWork(() => read.openRoleSession(bench.projectId, 'backend'))];
  for (const id of others) expect(await bench.call(id, 'request_push', {})).toMatchObject({ ok: false });
  expect(request()).toBeUndefined();

  const session = await lead();
  expect(await bench.call(session, 'request_push', { reason: 'You asked' })).toMatchObject({ ok: true, value: { status: 'waiting_for_owner' } });
  expect(request()).toMatchObject({ detail: { why: 'manager', reason: 'You asked', count: 1, others: 1 } });
  // Nothing else can be said with the tools: such a field is refused, or it changes nothing.
  const task = { title: 't', brief: 'b', acceptance: 'a', role: 'backend' };
  await bench.call(session, 'request_push', { force: true, remote: 'elsewhere', branch: 'main' });
  await bench.call(session, 'create_task', { ...task, mayPush: true, pushAllowed: true });
  await bench.call(session, 'update_task', { taskId: change, priority: 1, mayPush: true, pushAllowed: true, pushPolicy: 'auto' });
  await bench.call(session, 'approve_task', { taskId: change, headSha: before, push: true });
  expect(bench.tasks().some(({ mayPush }) => mayPush)).toBe(false);
  expect(read.project(bench.projectId)?.pushPolicy).toBe('ask');
  expect(read.pendingApprovals({ projectId: bench.projectId })).toHaveLength(1);
  expect(await there()).toBe(before);

  // One press on the card, for the commits that it shows.
  const { id } = request()!;
  expect((await bench.browser.ask('decideApproval', { params: { id }, body: { decision: 'allow', headSha: before } })).status).toBe(409);
  await bench.browser.call('decideApproval', { params: { id }, body: { decision: 'allow', headSha: await here() } });
  await bench.until('the push', () => read.push(bench.projectId).state === 'idle');
  expect(await there()).toBe(await here());
});

it('pushes the work of an allowed task without asking, and tells the Manager later without waking it', async () => {
  bench = await startTeam([manager(...idle), worker(write('a.txt'), submit())]);
  await addRemote();
  const session = await lead();
  const [id, dropped] = [await bench.addTask(), await bench.addTask({ role: 'frontend', dependsOn: [] })];
  for (const task of [id, dropped]) expect((await act(task, { action: 'allow_push', allowed: true })).status).toBe(200);
  const board = async () => (await bench.call(session, 'get_board', {})).value.tasks.map((task: { id: Id; pushAllowed?: true }) => [task.id, task.pushAllowed]);
  expect(await board()).toEqual(expect.arrayContaining([[id, true], [dropped, true]]));

  // It ends with the task.
  await act(dropped, { action: 'cancel' });
  expect(bench.task(dropped)).toMatchObject({ state: 'cancelled', mayPush: false });
  expect((await act(dropped, { action: 'allow_push', allowed: true })).status).toBe(409);

  const { headSha } = await bench.inState(id, 'review');
  await act(id, { action: 'approve_merge', headSha });
  await bench.inState(id, 'merged');
  expect(await bench.call(session, 'request_push', {})).toMatchObject({ ok: true, value: { status: 'pushing' } });
  await bench.until('the push', () => bench.app.store.read.push(bench.projectId).state === 'idle');
  expect(await there()).toBe(await here());
  expect(request()).toBeUndefined();
  expect(bench.task(id).mayPush).toBe(false);
  const news = bench.app.store.read.pendingMessages(bench.projectId, 'lead').filter(({ body }) => body.includes('is done'));
  expect(news).toMatchObject([{ sender: 'system', wakes: false }]);
  expect(await bench.call(session, 'request_push', {})).toMatchObject({ value: { status: 'nothing_to_push' } });
});

it('names no sign-in from the address of the remote, whoever asks and whatever fails', async () => {
  bench = await startTeam([manager(...idle), worker(...idle)]);
  await addRemote();
  // Nobody listens there, so this fails at once and nothing leaves the computer.
  await bench.git('remote', 'set-url', 'origin', 'http://somebody:s3cret-t0ken@127.0.0.1:1/shop.git');
  await bench.commit({ 'own.txt': 'x' });
  const params = { params: { id: bench.projectId } };
  const shown = await bench.browser.call('getPush', params);
  const session = await lead();
  const answers = [await bench.call(session, 'request_push', {}), shown];
  answers.push(await bench.browser.call('push', { ...params, body: { headSha: shown.headSha!, fromSha: shown.list.fromSha, remote: shown.remote! } }));
  await bench.until('the failure', () => bench.app.store.read.push(bench.projectId).state === 'failed');
  const failed = await bench.browser.call('getPush', params);
  expect(failed).toMatchObject({ state: 'failed', failure: { problem: 'unreachable' }, list: { count: 1 } });
  expect(JSON.stringify([answers, failed, bench.events(), request(), bench.prompts()])).not.toMatch(/s3cret|somebody/);
});
