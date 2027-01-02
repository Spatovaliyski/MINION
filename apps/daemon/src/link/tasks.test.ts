import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id, TaskAction } from '@orc/contracts';
import { worktreeDir } from '@orc/git';
import { boardAnswer } from '../team/answers.ts';
import { eventually, stopComputers } from './testing/link-bench.ts';
import { inState } from './testing/check-bench.ts';
import { commitIn, gitIn, placeIn } from './testing/share-bench.ts';
import { accountOn, addTask, hang, jobsHere, lendWork, placeOf, startWorkers, submitted, taskOf, turnsOn, workOn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const commit = (name = 'made.txt') => ({ type: 'write', path: name, content: `made with ${name}\n` }) as const;
const message = (pc: Awaited<ReturnType<typeof startWorkers>>['pc'], id: Id, body: string, pictures?: string[]) =>
  pc.browser.call('sendMessage', { params: { id: pc.app.store.read.task(id)!.projectId }, body: { idempotencyKey: `key-${Math.random()}-padding`, to: `task:${id}`, body, mode: 'interrupt', ...(pictures && { pictures }) } });

const act = (pc: Awaited<ReturnType<typeof startWorkers>>['pc'], id: Id, body: TaskAction) => pc.browser.call('taskAction', { params: { id }, body });

/** The header of a PNG, and bytes enough for several pieces. */
const picture = (bytes: number): string => {
  const file = Buffer.alloc(bytes, 7);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(file);
  file.writeUInt32BE(30, 16);
  file.writeUInt32BE(20, 20);
  return file.toString('base64');
};

describe('a task on a helper', () => {
  it('goes to the owner when a program is missing there, who reads which and where, and is not tried again and again', async () => {
    const { pc, mac, project } = await startWorkers();
    // Only now: with it from the start, the PC could not get busy and would take the task itself.
    commitIn(project.root, { 'minion.json': JSON.stringify({ setup: 'orc-no-such-program install', gates: [] }) });
    const id = addTask(pc, project.id, 'Needs a program');
    await inState(pc, id, 'needs_owner');
    const text = 'The program "orc-no-such-program" was not found on the computer "Test computer". Install it there';
    expect(taskOf(pc, id).lastError).toContain(`The other computer says: ${text}`);
    const tries = () => mac.log.filter(line => line.includes('orc-no-such-program')).length;
    expect(tries()).toBe(1);
    expect(mac.log.find(line => line.includes('orc-no-such-program'))).toContain('Test computer');
    await sleep(1000);
    expect([tries(), taskOf(pc, id).state, turnsOn(mac).length]).toEqual([1, 'needs_owner', 0]);
  });

  it('can search the project there, and hears where something is', async () => {
    const { pc, mac, project } = await startWorkers({ files: { 'hours.ts': 'export const openingHours = () => 9;\n' } });
    await eventually('the index', async () => pc.app.store.read.brainStatus(project.id).state === 'ready');
    const { promise: access, resolve } = Promise.withResolvers<{ url: string; token: string }>();
    const { run } = mac.fakes.claude;
    mac.fakes.claude.run = (request, approve) => (resolve(request.mcp!), run(request, approve));
    mac.scripts.push(workOn('Look', ...hang));
    addTask(pc, project.id, 'Look');
    await eventually('the agent', async () => turnsOn(mac).length === 1);
    const { url, token } = await access;
    const answer = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_project', arguments: { query: 'openingHours' } } }),
    });
    expect(JSON.parse(((await answer.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text)).toEqual({ files: [{ path: 'hours.ts', matches: ['1: openingHours'] }] });
  });

  it('sends pictures both ways: those of the owner, and what the agent looked at', async () => {
    const { pc, mac, project } = await startWorkers();
    const [given, seen] = [picture(700_000), picture(600_000)];
    mac.scripts.push({ name: 'looks', match: { role: 'worker', prompt: 'Like this' }, steps: [{ type: 'tool', name: 'Read', summary: 'A picture', picture: { data: seen } }, ...hang] }, workOn('Draw', ...hang));
    const id = addTask(pc, project.id, 'Draw');
    await eventually('the agent', async () => turnsOn(mac).length === 1);
    await message(pc, id, 'Like this', [given]);
    await eventually('its next turn', async () => turnsOn(mac).length === 2);
    expect(turnsOn(mac)[1]!.request.images).toEqual([{ type: 'image/png', data: given }]);
    const shown = await eventually('the picture', async () => pc.app.store.read.events(0, 10_000).map(({ payload }) => (payload as { picture?: { id: Id; bytes: number } }).picture).find(Boolean));
    expect(shown.bytes).toBe(600_000);
  });

  it('is worked on there as here, with everything that an agent says, uses and finds, and its commits come back', async () => {
    const { pc, mac, project, macId, pcId } = await startWorkers();
    mac.scripts.push(
      workOn('Write it', { type: 'text', text: 'On it' }, { type: 'tool', name: 'Read', summary: 'Looks around' }, commit(), { type: 'mcp', tool: 'save_note', input: { text: 'The tests need a database' }, required: true }, submitted, { type: 'done', text: 'Finished' }),
    );
    const id = addTask(pc, project.id, 'Write it');
    const task = await inState(pc, id, 'verifying', 'review');
    expect(task).toMatchObject({ machineId: macId, makers: [macId] });
    expect(gitIn(project.root, ['show', `${task.branch}:made.txt`])).toBe('made with made.txt');

    expect(turnsOn(mac)).toHaveLength(1);
    const { request } = turnsOn(mac)[0]!;
    expect(request).toMatchObject({ isLent: true, access: 'write', cwd: placeIn(mac, pcId, project.id).folder(id), account: { id: accountOn(mac) } });
    expect(request.prompt).toContain('Brief of Write it');
    expect(request.instructions).toContain('Rules of developer');

    await eventually('the job to be over', async () => jobsHere(mac).length === 0);
    const session = pc.app.store.read.sessionViews({ projectId: project.id, archived: false }).find(({ taskId }) => taskId === id)!;
    const text = JSON.stringify(pc.app.store.read.timeline(session.id, { limit: 50 }));
    for (const seen of ['On it', 'Looks around']) expect(text).toContain(seen);
    expect(text).not.toContain(request.cwd);
    expect(text).not.toContain(accountOn(mac));
    expect(pc.app.store.read.lastTurn(session.id)).toMatchObject({ state: 'ok' });
    expect(pc.app.store.read.lastTurn(session.id)!.outputTokens).toBeGreaterThan(0);
  });

  it('goes to the computers that have room, each only as many as it lends', async () => {
    const { pc, mac, project, macId } = await startWorkers({ slots: 2, linkSlots: 2 });
    const boardNow = () => boardAnswer(pc.app.store.read, project.id, 'lead', Date.now(), { leadSlots: 1, workerSlots: 2, resourceBlock: null, helpers: pc.link().tasks.offers() });
    const takes = ['changes of developer', 'reports', 'checks'];
    expect((await pc.machine(mac)).offer).toMatchObject({ slots: 2, free: 2 });
    expect(boardNow().computers).toEqual([{ name: 'Mac', slotsInUse: '0 of 2', takes }]);

    for (const computer of [pc, mac]) computer.scripts.push(workOn('Job', ...hang));
    const ids = Array.from({ length: 3 }, (_, i) => addTask(pc, project.id, `Job ${i}`));
    await eventually('one to run there', async () => ids.every(id => taskOf(pc, id).state === 'running') && (await pc.machine(mac)).offer?.free === 1);
    expect((await pc.machine(mac)).offer?.slots).toBe(2);
    expect(boardNow().computers).toEqual([{ name: 'Mac', slotsInUse: '1 of 2', takes }]);

    ids.push(...[3, 4].map(nth => addTask(pc, project.id, `Job ${nth}`)));
    await eventually('four to run', async () => ids.filter(id => taskOf(pc, id).state === 'running').length === 4);
    await sleep(500);
    const places = ids.map(id => placeOf(pc, id));
    expect(places.toSorted()).toEqual(['Mac', 'Mac', 'PC', 'PC', null]);
    await eventually('both agents there', async () => turnsOn(mac).length === 2);

    const board = boardNow();
    expect(board.computers).toEqual([{ name: 'Mac', slotsInUse: '2 of 2', takes }]);
    expect((board.tasks as { computer?: string }[]).filter(({ computer }) => computer === 'Mac')).toHaveLength(2);
    expect(JSON.stringify(boardAnswer(pc.app.store.read, project.id, 'adviser', Date.now(), { leadSlots: 1, workerSlots: 2, resourceBlock: null }))).not.toContain('Mac');

    // One of them is done: its slot goes to the one that waits.
    const there = ids.find(id => taskOf(pc, id).machineId === macId)!;
    await act(pc, there, { action: 'cancel' });
    await eventually('the last one', async () => ids.every(id => taskOf(pc, id).state !== 'ready'));
    await eventually('the folder to be gone there', async () => !gitIn(placeIn(mac, await pc.id(), project.id).repo, ['worktree', 'list']).includes(there));
  });

  it('is only what its owner has chosen: roles, reports, and no more of an account than it allows on all computers', async () => {
    const { pc, mac, project, macId } = await startWorkers({ linkSlots: 4, lending: { roles: [] } });
    mac.scripts.push(workOn('Report', ...hang), workOn('Change', ...hang));
    const change = addTask(pc, project.id, 'Change A');
    const report = addTask(pc, project.id, 'Report A', { kind: 'report', role: 'adviser' });
    await eventually('the report to begin', async () => turnsOn(mac).length === 1);
    expect(turnsOn(mac)[0]!.request.access).toBe('read');
    expect(taskOf(pc, report).machineId).toBe(macId);
    await sleep(300);
    expect(taskOf(pc, change)).toMatchObject({ state: 'ready', machineId: null });

    // Two turns of this account run by now: one here, one there.
    pc.app.store.tx(w => w.updateAccount(accountOn(pc), { maxParallel: 2 }));
    await lendWork(mac, pc, {}, 4);
    await sleep(500);
    expect(taskOf(pc, change).state).toBe('ready');
    expect(JSON.stringify(taskOf(pc, change).wait)).toContain('account_busy');
    await act(pc, report, { action: 'cancel' });
    await eventually('the change to begin', async () => turnsOn(mac).length === 2);
  });

  it('waits when the account is used up there, without a change to that of this computer', async () => {
    const { pc, mac, project, macId } = await startWorkers();
    mac.scripts.push(workOn('Full', { type: 'limit', resetsInMs: 3_600_000 }));
    const known = () => (({ status, sandbox, limitedUntil, enabled }) => ({ status, sandbox, limitedUntil, enabled }))(pc.app.store.read.account(accountOn(pc))!);
    const before = known();
    const id = addTask(pc, project.id, 'Full');
    await eventually('the limit to be known', async () => pc.app.store.read.machineAccounts(macId).some(({ limitedUntil }) => limitedUntil !== null));
    await inState(pc, id, 'ready');
    expect(known()).toEqual(before);
    expect(mac.app.store.read.account(accountOn(mac))!.limitedUntil).toBeGreaterThan(Date.now());
    await sleep(500);
    expect(turnsOn(mac)).toHaveLength(1);
  });

  it('stays with its computer and its conversation for what comes after the checks', async () => {
    const { pc, mac, project, macId } = await startWorkers();
    mac.scripts.push({ name: 'again', match: { role: 'worker', resume: true }, steps: [commit('second.txt'), submitted] }, workOn('Twice', commit(), submitted));
    const id = addTask(pc, project.id, 'Twice');
    await inState(pc, id, 'review');
    // As an attempt to merge leaves it: a folder here, of the commit before.
    const folder = worktreeDir(path.join(pc.dataDir, 'worktrees'), id);
    gitIn(project.root, ['worktree', 'add', '-q', folder, taskOf(pc, id).branch!]);
    pc.app.store.tx(w => w.updateTask(id, { worktree: folder }, Date.now()));
    // Room here now, and it still goes back to where it was.
    pc.app.store.tx(w => w.saveSettings({ general: { workerSlots: 3 } }));
    await act(pc, id, { action: 'request_changes', message: 'Once more' });
    await eventually('the second turn', async () => turnsOn(mac).length === 2);
    expect(turnsOn(mac)[1]!.request).toMatchObject({ resumeRef: expect.any(String), cwd: turnsOn(mac)[0]!.request.cwd });
    expect(turnsOn(mac)[1]!.request.prompt).toContain('Once more');
    const task = await inState(pc, id, 'review');
    expect(task.machineId).toBe(macId);
    expect(gitIn(project.root, ['ls-tree', '--name-only', task.branch!])).toContain('second.txt');

    // The folder here knows nothing of the last commit, and must not be taken for a change that undoes it.
    await act(pc, id, { action: 'approve_merge', headSha: task.headSha! });
    await inState(pc, id, 'merged');
    expect(gitIn(project.root, ['ls-tree', '--name-only', 'main']).split('\n').toSorted()).toEqual(['README.md', 'made.txt', 'second.txt']);
    expect(gitIn(project.root, ['log', '--format=%B', 'main'])).not.toContain('Found in the folder');
  });

  it('asks here, and the answer starts its next turn there', async () => {
    const { pc, mac, project, macId } = await startWorkers();
    mac.scripts.push(
      { name: 'answered', match: { role: 'worker', resume: true }, steps: hang },
      workOn('Which', { type: 'mcp', tool: 'ask_lead', input: { question: 'Red or blue?', options: ['Red', 'Blue'] }, required: true }),
    );
    const id = addTask(pc, project.id, 'Which');
    const asked = await eventually('the question', async () => pc.app.store.read.openQuestions({ projectId: project.id })[0]);
    expect(asked.body).toBe('Red or blue?');
    await eventually('its turn to end', async () => jobsHere(mac).length === 0);
    expect(turnsOn(mac)).toHaveLength(1);
    await pc.browser.call('answerQuestion', { params: { id: asked.id }, body: { answer: 'Blue' } });
    await eventually('the next turn', async () => turnsOn(mac).length === 2);
    expect(turnsOn(mac)[1]!.request.prompt).toContain('Blue');
    expect(taskOf(pc, id)).toMatchObject({ state: 'running', machineId: macId });
  });

  it('has its requests, messages and stops cross the link', async () => {
    const { pc, mac, project } = await startWorkers();
    mac.scripts.push(
      { name: 'message', match: { role: 'worker', prompt: 'A word' }, steps: [{ type: 'text', text: 'Heard it' }, { type: 'hang' }] },
      workOn(
        'Ask',
        { type: 'approval', title: 'Run a program', detail: { kind: 'command', command: 'npm publish', cwd: '/there' }, allowed: [{ type: 'text', text: 'It was allowed' }], denied: [{ type: 'text', text: 'It was denied' }] },
        { type: 'hang' },
      ),
    );
    const id = addTask(pc, project.id, 'Ask');
    const asked = await eventually('the request', async () => pc.app.store.read.pendingApprovals({ taskId: id })[0]);
    expect(asked.title).toBe('On Mac: Run a program');
    await pc.browser.call('decideApproval', { params: { id: asked.id }, body: { decision: 'allow' } });
    const session = () => pc.app.store.read.sessionViews({ projectId: project.id, archived: false }).find(({ taskId }) => taskId === id)!;
    const says = (text: string) => eventually(text, async () => JSON.stringify(pc.app.store.read.timeline(session().id, { limit: 50 })).includes(text));
    await says('It was allowed');
    await message(pc, id, 'A word');
    await says('Heard it');
    await pc.browser.call('interruptSession', { params: { id: session().id } });
    await eventually('the agent there to stop', async () => jobsHere(mac).length === 0);
    expect(turnsOn(mac).at(-1)!.done).toMatchObject({ outcome: 'interrupted' });
  });
});
