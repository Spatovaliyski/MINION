import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { eventually, pairRaw, stopComputers, type Computer } from './testing/link-bench.ts';
import { emitTask } from '../tasks/steps.ts';
import { inState } from './testing/check-bench.ts';
import { gitIn, placeIn, type Sharer } from './testing/share-bench.ts';
import { accountOn, addTask, hang, jobsHere, lendWork, placeOf, startWorkers, submitted, taskOf, turnsOn, workOn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const made = { type: 'write', path: 'made.txt', content: 'made there\n' } as const;
const withSlots = (pc: Computer, workerSlots: number) => pc.browser.call('updateSettings', { body: { workerSlots } });
const waitOf = (pc: Computer, id: string, code: string) => eventually(`${id} to wait for ${code}`, async () => taskOf(pc, id).wait.find(reason => reason.code === code));
const toManager = (pc: Computer, projectId: string) => JSON.stringify(pc.app.store.read.pendingMessages(projectId, 'lead'));

describe('a task whose helper is gone', () => {
  it('goes back to the queue by itself when it has no commits, and its message names nobody', async () => {
    const { pc, mac, project } = await startWorkers();
    mac.scripts.push(workOn('Lost', made, ...hang));
    pc.scripts.push(workOn('Lost', ...hang));
    const id = addTask(pc, project.id, 'Lost');
    await eventually('the agent there', async () => turnsOn(mac)[0]?.calls !== undefined && jobsHere(mac).length === 1);
    await eventually('the turn', async () => pc.app.store.read.tasks({ states: ['running'] }).length === 2);
    await withSlots(pc, 2);
    await mac.stop();
    await eventually('the task to run here', async () => placeOf(pc, id) === 'PC');
    expect(taskOf(pc, id)).toMatchObject({ machineId: null, fromHelper: false, makers: [] });
    expect(toManager(pc, project.id)).toContain('It is back in the queue');
    expect(toManager(pc, project.id)).not.toContain('Mac');
    // It said so itself, and took nothing new while it closed.
    expect(pc.log.join('\n')).not.toContain('did not come back in time');
  });

  it('keeps its commits and waits when it has any, until the owner lets exactly these go on here', async () => {
    const { pc, mac, project } = await startWorkers({ options: { transfer: { graceMs: 500 } } });
    mac.scripts.push(workOn('Kept', made, submitted));
    pc.scripts.push(workOn('Kept', ...hang));
    const id = addTask(pc, project.id, 'Kept');
    const { headSha } = await inState(pc, id, 'review');
    await withSlots(pc, 3);
    await mac.stop();
    await pc.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'More' } });
    const reason = await waitOf(pc, id, 'machine_lost');
    expect(reason.text).toContain('or until the owner lets it go on here');
    expect(taskOf(pc, id)).toMatchObject({ state: 'ready', machineId: null, fromHelper: true, headSha });
    expect(turnsOn(pc).some(({ request }) => request.prompt.includes('Kept'))).toBe(false);

    const ask = (sha: string) => pc.browser.ask('continueHere', { params: { id }, body: { headSha: sha } });
    expect((await ask('a'.repeat(40))).json).toMatchObject({ error: { code: 'stale' } });
    expect(taskOf(pc, id).state).toBe('ready');
    expect((await ask(headSha!)).status).toBe(200);
    await eventually('the task to run here', async () => placeOf(pc, id) === 'PC');
    const { request } = await eventually('its agent', async () => turnsOn(pc).find(turn => turn.request.prompt.includes('Kept')));
    expect(gitIn(request.cwd, ['rev-parse', 'HEAD'])).toBe(headSha);
    expect((await ask(headSha!)).json).toMatchObject({ error: { code: 'conflict' } });
  });

  it('hands its commits on only to another helper that takes those of others, and runs nothing here', async () => {
    const { pc, mac, mini, project, machineIds } = await startWorkers({ helpers: ['Mac', 'Mini'], lending: { roles: [] }, options: { transfer: { graceMs: 500 } } });
    mac.scripts.push(workOn('Handed', made, submitted));
    mini.scripts.push(workOn('Handed', ...hang));
    await lendWork(mac, pc);
    const id = addTask(pc, project.id, 'Handed');
    const { headSha } = await inState(pc, id, 'review');
    await lendWork(mini, pc, { foreign: false });
    await withSlots(pc, 3);
    await mac.stop();
    await pc.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'More' } });
    await waitOf(pc, id, 'machine_lost');
    expect(turnsOn(mini)).toEqual([]);

    await lendWork(mini, pc, { foreign: true });
    await eventually('the other helper to take it', async () => placeOf(pc, id) === 'Mini');
    const { request } = await eventually('its agent', async () => turnsOn(mini)[0]);
    expect(gitIn(request.cwd, ['rev-parse', 'HEAD'])).toBe(headSha);
    expect(taskOf(pc, id)).toMatchObject({ machineId: machineIds[1], fromHelper: true });
    expect(turnsOn(pc).some(({ request: { prompt } }) => prompt.includes('Handed'))).toBe(false);
  });

  it('stays with it while only this app restarts, with what was made so far', async () => {
    const { pc, mac, project, macId, pcId } = await startWorkers();
    mac.scripts.push({ name: 'again', match: { role: 'worker', resume: true }, steps: [submitted] }, workOn('Restart', made, ...hang));
    const id = addTask(pc, project.id, 'Restart');
    await eventually('the file there', async () => existsSync(path.join(placeIn(mac, pcId, project.id).folder(id), 'made.txt')));
    await pc.restart();
    const task = await inState(pc, id, 'review');
    expect(task.machineId).toBe(macId);
    expect(gitIn(project.root, ['show', `${task.branch}:made.txt`])).toBe('made there');
  });
});

describe('three computers', () => {
  it('share the work, and losing one leaves the others alone and hands on only what may go on elsewhere', async () => {
    const { pc, mac, mini, project, machineIds } = await startWorkers({ helpers: ['Mac', 'Mini'], slots: 1, linkSlots: 1, lending: { foreign: true }, options: { transfer: { graceMs: 500 } } });
    for (const computer of [pc, mac, mini]) computer.scripts.push(workOn('Spread', made, ...hang));
    // The account is the same everywhere, and two turns in all is its limit.
    pc.app.store.tx(w => w.updateAccount(accountOn(pc), { maxParallel: 2 }));
    const ids = [1, 2, 3].map(nth => addTask(pc, project.id, `Spread ${nth}`));
    const running = async () => (ids.map(id => placeOf(pc, id))).filter(place => place !== null);
    await eventually('two to run', async () => (await running()).length === 2);
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(await running()).toHaveLength(2);
    pc.app.store.tx(w => w.updateAccount(accountOn(pc), { maxParallel: 10 }));
    await withSlots(pc, 1);
    await eventually('all of them to run', async () => (await running()).toSorted().join() === 'Mac,Mini,PC');

    const [onMac, onMini] = machineIds.map(machineId => ids.find(id => taskOf(pc, id).machineId === machineId)!) as [string, string];
    await eventually('both agents', async () => turnsOn(mac).length === 1 && turnsOn(mini).length === 1);
    const before = taskOf(pc, onMini).runEpoch;
    await mac.stop();
    await eventually('the task to leave the Mac', async () => taskOf(pc, onMac).machineId === null);
    expect(taskOf(pc, onMini)).toMatchObject({ state: 'running', runEpoch: before });
    expect(turnsOn(mini)[0]!.done).toBeNull();
    // Nothing that the one left behind hears names the other.
    expect(JSON.stringify(turnsOn(mini).map(({ request }) => request))).not.toContain(machineIds[0]!);

    await lendWork(mini, pc, { foreign: true });
    await eventually('the other helper to take it', async () => placeOf(pc, onMac) === 'Mini');
  });
});

describe('lending that is taken back', () => {
  let third: Id;
  const lending = { full: true, foreign: true };
  const cases: [string, (main: Sharer, id: string, project: string) => void, object][] = [
    ['the role', () => {}, { roles: [] }],
    ['the account', () => {}, { accounts: [] }],
    ['work without a sandbox', (pc, _id, project) => pc.app.store.tx(w => w.updateProject(project, { approvalMode: 'full' })), { full: false }],
    ['the commits of others', (pc, id) => pc.app.store.tx(w => w.addTaskMaker(id, third, Date.now())), { foreign: false }],
    ['everything', () => {}, { mode: 'off' }],
  ];
  it('ends the agents that it no longer covers at once, and the main has its tasks back', async () => {
    const { pc, mac, project, macId, pcId } = await startWorkers({ lending });
    third = (await pairRaw(pc, 'Third')).id;
    mac.scripts.push(workOn('Taken', ...hang));
    for (const [nth, [what, before, less]] of cases.entries()) {
      await lendWork(mac, pc, lending);
      // Nobody hears of it before it is as this case wants it.
      const id = `taken-${nth}`;
      pc.app.store.tx(w => w.createTask({ id, projectId: project.id, role: 'developer', title: `Taken ${nth}`, brief: 'b', acceptance: 'a', createdAt: Date.now() }));
      before(pc, id, project.id);
      pc.app.store.tx(w => emitTask(w, id, Date.now()));
      await eventually(`${what}: the agent`, async () => turnsOn(mac).length === nth + 1 && jobsHere(mac).length === 1);
      await lendWork(mac, pc, { ...lending, ...less });
      await eventually(`${what}: its end`, async () => turnsOn(mac)[nth]!.done?.outcome === 'interrupted');
      expect(jobsHere(mac), what).toEqual([]);
      await eventually(`${what}: the task to be back`, async () => taskOf(pc, id).state === 'ready' && taskOf(pc, id).machineId === null);
      await pc.browser.call('taskAction', { params: { id }, body: { action: 'cancel' } });
    }

    // The total is the owner's as well, and whoever is connected hears of it without asking.
    await lendWork(mac, pc);
    for (const linkSlots of [4, 1]) {
      await mac.browser.call('updateMachineSettings', { body: { linkSlots } });
      await eventually('the new offer', async () => {
        const { offer } = await pc.machine(mac);
        return offer?.slots === linkSlots && offer.free === linkSlots;
      });
    }

    await lendWork(mac, pc, lending);
    const last = addTask(pc, project.id, 'Taken by unlinking');
    await eventually('the last agent', async () => turnsOn(mac).length === cases.length + 1);
    await mac.browser.call('unlinkMachine', { params: { id: pcId } });
    await eventually('its end', async () => turnsOn(mac).at(-1)!.done?.outcome === 'interrupted');
    await eventually('the task to be back', async () => taskOf(pc, last).state === 'ready' && taskOf(pc, last).machineId === null);
  });
});
