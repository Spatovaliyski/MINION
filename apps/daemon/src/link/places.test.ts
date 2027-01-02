/** Where tasks run is chosen: for a project, and for one task. A PC decides, with a Mac and a Mini that work for it. */
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { boardAnswer, taskAnswer } from '../team/answers.ts';
import { inState } from './testing/check-bench.ts';
import { begin, confirm, handoverIs } from './testing/handover-bench.ts';
import { eventually, stopComputers, type Computer } from './testing/link-bench.ts';
import { hang, lendWork, placeOf, startWorkers, submitted, taskOf, turnsOn, workOn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const made = { type: 'write', path: 'made.txt', content: 'made there\n' } as const;
/** Every agent works until it is stopped, and the PC has more free slots than both others together. */
const start = async (more: Parameters<typeof startWorkers>[0] = {}) => {
  const bench = await startWorkers({ helpers: ['Mac', 'Mini'], slots: 6, linkSlots: 1, ...more });
  for (const computer of [bench.pc, ...bench.helpers]) computer.scripts.push(workOn('Job', ...hang));
  const { pc, project } = bench;
  return {
    ...bench,
    miniId: bench.machineIds[1]!,
    add: async (title: string, runsOn?: Id) =>
      (await pc.browser.call('createTask', { params: { id: project.id }, body: { title, brief: `Brief of ${title}`, acceptance: 'It is done', role: 'developer', ...(runsOn && { runsOn }) } })).id,
    choose: (id: Id, runsOn: Id | null) => pc.browser.ask('updateTask', { params: { id }, body: { runsOn } }),
    forProject: (runsOn: 'auto' | 'here' | 'helpers') => pc.browser.ask('updateProject', { params: { id: project.id }, body: { runsOn } }),
    share: (...ids: Id[]) => pc.browser.call('setProjectMachines', { params: { id: project.id }, body: { helpers: ids.map(machineId => ({ machineId, sendIgnoredFiles: false })), helperGates: null } }),
  };
};
const runsOn = (pc: Computer, id: Id, name: string) => eventually(`${id} to run on ${name}`, async () => placeOf(pc, id) === name);
const waitsFor = (pc: Computer, id: Id, text: string) => eventually(`${id}: ${text}`, async () => taskOf(pc, id).state === 'ready' && taskOf(pc, id).wait.some(reason => reason.text === text));

describe('the computer that was chosen for a task', () => {
  it('gets it while this one has free slots, and is waited for while it is busy, until the choice changes', async () => {
    const { pc, mac, macId, miniId, add, choose } = await start();
    const first = await add('Job 1', macId);
    await runsOn(pc, first, 'Mac');
    await eventually('its agent', async () => turnsOn(mac).length === 1);
    const second = await add('Job 2', macId);
    await waitsFor(pc, second, 'Waits for Mac: it is busy');
    await sleep(400);
    expect([placeOf(pc, second), turnsOn(pc).length]).toEqual([null, 0]);
    expect((await choose(second, miniId)).status).toBe(200);
    await runsOn(pc, second, 'Mini');

    const third = await add('Job 3', macId);
    await waitsFor(pc, third, 'Waits for Mac: it is busy');
    expect((await choose(third, null)).status).toBe(200);
    await runsOn(pc, third, 'PC');
    expect(pc.app.store.read.taskView(third)).not.toHaveProperty('runsOn');

    // Each has begun by now, so it stays.
    for (const [id, place] of [[first, 'here'], [third, macId]] as const) expect((await choose(id, place)).json.error?.code).toBe('conflict');
    expect((await pc.browser.ask('updateTask', { params: { id: first }, body: { priority: 5 } })).status).toBe(200);
  });

  it('has to take that kind of work, and nobody else does it instead', async () => {
    const { pc, mac, macId, add, choose } = await start();
    await lendWork(mac, pc, { roles: [] }, 1);
    const id = await add('Job', macId);
    await waitsFor(pc, id, 'Waits for Mac: it takes no changes by developer');
    await lendWork(mac, pc, { mode: 'checks', reports: false, roles: [], accounts: [] }, 1);
    await waitsFor(pc, id, 'Waits for Mac: it takes only checks');
    await sleep(400);
    expect([pc, mac].flatMap(turnsOn)).toEqual([]);
    // Only the Manager hears a name.
    const { read } = pc.app.store;
    const limits = { leadSlots: 1, workerSlots: 6, resourceBlock: null };
    const { projectId } = taskOf(pc, id);
    for (const answer of [boardAnswer(read, projectId, 'worker', Date.now(), limits), taskAnswer(read, id, Date.now(), 'worker')]) {
      expect(JSON.stringify(answer)).not.toMatch(/Mac|Mini/);
      expect(JSON.stringify(answer)).toContain('Waits for another computer: it takes only checks');
    }
    expect(JSON.stringify(boardAnswer(read, projectId, 'lead', Date.now(), limits))).toContain('Waits for Mac');
    await choose(id, 'here');
    await runsOn(pc, id, 'PC');
  });

  it('is waited for while it is away, also with work that had begun there, and never replaced by itself', async () => {
    const { pc, mac, macId, add, choose } = await start({ linkSlots: 2, options: { transfer: { graceMs: 500 } } });
    const begun = await add('Job 1', macId);
    await runsOn(pc, begun, 'Mac');
    await eventually('its agent', async () => turnsOn(mac).length === 1);
    await mac.stop();
    await waitsFor(pc, begun, 'Waits for Mac: it is not connected');
    const fresh = await add('Job 2', macId);
    await waitsFor(pc, fresh, 'Waits for Mac: it is not connected');
    await sleep(1000);
    expect([placeOf(pc, begun), placeOf(pc, fresh), turnsOn(pc).length]).toEqual([null, null, 0]);
    // What had begun left nothing behind, so this one can go elsewhere too.
    for (const id of [begun, fresh]) {
      await choose(id, 'here');
      await runsOn(pc, id, 'PC');
    }
  });

  it('keeps a task with commits: no other choice, and it runs here only when the owner lets exactly these go on', async () => {
    const { pc, mac, macId, miniId, project, add, choose } = await start({ lending: { foreign: true }, options: { transfer: { graceMs: 500 } } });
    mac.scripts.unshift(workOn('Kept', made, submitted));
    pc.scripts.unshift(workOn('Kept', ...hang));
    const id = await add('Kept', macId);
    const { headSha } = await inState(pc, id, 'review');
    await mac.stop();
    await pc.browser.call('taskAction', { params: { id }, body: { action: 'request_changes', message: 'More' } });
    const reason = await eventually('the reason', async () => taskOf(pc, id).wait.find(({ code }) => code === 'machine_lost'));
    expect(reason.text).toMatch(/^Waits for Mac: it is not connected\./);
    for (const place of ['here', miniId, null]) expect((await choose(id, place)).json.error?.code).toBe('conflict');
    // The Mini would take work of others, and was not chosen.
    await sleep(500);
    expect(placeOf(pc, id)).toBeNull();
    await pc.browser.call('updateProject', { params: { id: project.id }, body: { runsOn: 'helpers' } });
    await pc.browser.call('continueHere', { params: { id }, body: { headSha: headSha! } });
    await runsOn(pc, id, 'PC');
  });

  it('can only be one that works for the project', async () => {
    const { pc, mac, project, macId, miniId, share, choose, add } = await start();
    await lendWork(mac, pc, { roles: [] }, 1);
    await share(macId);
    const body = { title: 'Job', brief: 'b', acceptance: 'a', role: 'developer', runsOn: miniId };
    expect((await pc.browser.ask('createTask', { params: { id: project.id }, body })).json.error?.code).toBe('invalid');
    const id = await add('Job', macId);
    expect((await choose(id, 'nobody')).json.error?.code).toBe('invalid');
  });
});

describe('the choice of a project', () => {
  it('keeps everything off this computer or on it, except a task that says otherwise', async () => {
    const { pc, project, add, forProject } = await start();
    expect((await forProject('helpers')).status).toBe(200);
    const ids = [await add('Job 1'), await add('Job 2')];
    await eventually('both elsewhere', async () => ids.map(id => placeOf(pc, id)).toSorted().join() === 'Mac,Mini');
    const third = await add('Job 3');
    await waitsFor(pc, third, 'Waits for a linked computer: Mac is busy, Mini is busy');
    expect(turnsOn(pc)).toEqual([]);
    await runsOn(pc, await add('Job 4', 'here'), 'PC');
    await forProject('here');
    await runsOn(pc, third, 'PC');
    await forProject('auto');
    expect(pc.app.store.read.projectView(project.id)).not.toHaveProperty('runsOn');
  });

  it('is waited for with a reason when its last helper goes, and no task is left with a computer that is gone', async () => {
    const { pc, mac, macId, miniId, share, add, choose, forProject } = await start();
    await lendWork(mac, pc, { roles: [] }, 1);
    const id = await add('Job', macId);
    await waitsFor(pc, id, 'Waits for Mac: it takes no changes by developer');
    await forProject('helpers');
    await share(macId);
    await pc.browser.call('unlinkMachine', { params: { id: macId } });
    await eventually('the reason', async () => taskOf(pc, id).wait.some(({ code, text }) => code === 'machine_choice' && text.includes('none works for it')));
    expect(pc.app.store.read.taskView(id)).not.toHaveProperty('runsOn');
    expect(pc.app.store.read.events(0, 10_000).some(({ type, payload }) => type === 'task.updated' && (payload as { task: { id: Id; runsOn?: Id } }).task.id === id)).toBe(true);
    expect(turnsOn(pc)).toEqual([]);
    expect((await choose(id, macId)).json.error?.code).toBe('invalid');
    await forProject('auto');
    await runsOn(pc, id, 'PC');
    expect((await forProject('helpers')).json.error?.code).toBe('rule_broken');
    await share(miniId);
    expect((await forProject('helpers')).status).toBe(200);
  });

  it('becomes the default on a new main, where the tasks that were to run there do', async () => {
    const { pc, mac, mini, project, macId, miniId, add, forProject } = await start();
    for (const helper of [mac, mini]) await lendWork(helper, pc, { roles: [] }, 1);
    await forProject('helpers');
    const [onMac, onMini, here, any] = [await add('Job 1', macId), await add('Job 2', miniId), await add('Job 3', 'here'), await add('Job 4')];
    await runsOn(pc, here, 'PC');
    await pc.browser.call('taskAction', { params: { id: here }, body: { action: 'cancel' } });
    await begin(pc, mac, project.id);
    await Promise.all([handoverIs(pc, project.id, 'done'), handoverIs(mac, project.id, 'done')]);
    const { read } = mac.app.store;
    expect(read.project(project.id)!.runsOn).toBe('auto');
    expect([onMac, onMini, any].map(id => read.task(id)!.runsOn)).toEqual(['here', null, null]);
    expect([pc.app.store.read.project(project.id)!.runsOn, ...[onMac, onMini].map(id => taskOf(pc, id).runsOn)]).toEqual(['auto', null, null]);
    await confirm(mac, project.id);
    await eventually('them to run there', async () => turnsOn(mac).length > 0);
  });
});
