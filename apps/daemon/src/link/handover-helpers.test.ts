/** A project moves from a PC to a Mac while a third computer, the Mini, works for it. Links and lending are between two computers and never move. */
import { randomUUID, sign } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Id } from '@orc/contracts';
import { begin, confirm, createTask, handoverIs, handoverOn, mainOn, move, photograph, write } from './testing/handover-bench.ts';
import { connected, eventually, everythingStored, pair, pairRaw, stopComputers } from './testing/link-bench.ts';
import { copyOf, gitIn, placeIn, share, type Sharer } from './testing/share-bench.ts';
import { hang, jobsHere, lendWork, startWorkers, submitted, turnsOn, workOn } from './testing/task-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 });
afterEach(stopComputers);

/** The Mac lends nothing. All agents of the PC itself are busy, so the rest goes to the Mini. */
const start = async (graceMs: number) => {
  const { pc, mac, mini, project, pcId, machineIds } = await startWorkers({ helpers: ['Mac', 'Mini'], slots: 1, options: { transfer: { graceMs } } });
  await lendWork(mac, pc, { mode: 'off' });
  const blocker = await createTask(pc, project.id, 'Blocks the PC', { runsOn: 'here' });
  await eventually('the PC to be busy', async () => turnsOn(pc).length === 1);
  const miniId = machineIds[1]!;
  return {
    pc, mac, mini, projectId: project.id, pcId, macId: machineIds[0]!, miniId,
    place: placeIn(mini, pcId, project.id),
    /** So that only the work of the Mini is left to wait for. */
    letGo: () => pc.browser.call('taskAction', { params: { id: blocker }, body: { action: 'cancel' } }),
  };
};
const isAtWork = (computer: Sharer, title: string) => eventually(`"${title}" on ${computer.name}`, async () => turnsOn(computer).some(({ script, done }) => script === title && !done));
const ownerHears = (computer: Sharer, projectId: Id): string => JSON.stringify(computer.app.store.read.events(0, 10_000).filter(event => event.projectId === projectId && event.type === 'message.created'));

describe('a third computer that helps with a project that moves', () => {
  it('ends its work or finishes it first, forgets the project, and helps the new main only once it was linked and lends itself there', async () => {
    const { pc, mac, mini, projectId, macId, miniId, place, letGo } = await start(5000);
    mini.scripts.push(workOn('Finishes', { type: 'delay', ms: 1000 }, write('finished.txt', 'on the Mini'), submitted), workOn('Never ends', ...hang));
    const finishes = await createTask(pc, projectId, 'Finishes');
    const paused = await createTask(pc, projectId, 'Never ends');
    await isAtWork(mini, 'Never ends');
    await isAtWork(mini, 'Finishes');
    await letGo();
    await begin(pc, mac, projectId);
    // Both may go on as long as the owner lets them, also there.
    await eventually('the first one to be back', async () => pc.app.store.read.task(finishes)?.state === 'verifying');
    expect((await handoverOn(pc, projectId))?.waitsFor.map(({ taskId }) => taskId)).toContain(paused);
    await pc.browser.call('interruptSession', { params: { id: pc.app.store.read.openTaskSession(paused)!.id } });
    await Promise.all([handoverIs(pc, projectId, 'done'), handoverIs(mac, projectId, 'done')]);

    const { read } = mac.app.store;
    expect(read.task(finishes)).toMatchObject({ state: 'ready', headSha: expect.any(String), fromHelper: true });
    expect(gitIn(read.project(projectId)!.rootPath, ['show', `${read.task(finishes)!.branch}:finished.txt`])).toBe('on the Mini');
    expect(read.task(paused)).toMatchObject({ state: 'ready', headSha: null, fromHelper: false });
    await eventually('the Mini to have nothing of it', async () => jobsHere(mini).length === 0 && !existsSync(place.root) && mini.app.store.read.projectCopies().length === 0);
    expect(turnsOn(mini).every(({ done }) => done)).toBe(true);
    // The result names who has to be linked again, and only where they are known.
    expect(ownerHears(pc, projectId)).toMatch(/These computers helped with it here: .*Mini/);
    expect(pc.app.store.read.projectHelpers(projectId)).toEqual([]);
    expect(read.projectHelpers(projectId)).toEqual([]);
    expect(read.machines().map(({ name }) => name)).toEqual(['PC']);
    expect(everythingStored(mac)).not.toContain(miniId);

    await confirm(mac, projectId);
    const ask = async () => (await mac.browser.ask('setProjectMachines', { params: { id: projectId }, body: { helpers: [{ machineId: miniId, sendIgnoredFiles: false }], helperGates: null } })).json.error?.code;
    expect(await ask()).toBe('not_found');
    await pair(mac, mini);
    // Linked is not lent. What it lends to the PC is for the PC.
    expect(await ask()).toBeUndefined();
    expect((await mini.machine(mac)).lending.mode).toBe('off');
    expect((await mini.machine(pc)).lending.mode).toBe('custom');
    mac.app.store.tx(w => w.saveSettings({ general: { workerSlots: 1 } }));
    mac.scripts.push(workOn('Blocks the Mac', ...hang));
    await createTask(mac, projectId, 'Blocks the Mac', { runsOn: 'here' });
    await isAtWork(mac, 'Blocks the Mac');
    mini.scripts.push(workOn('Once more', ...hang));
    const again = await createTask(mac, projectId, 'Once more');
    await sleep(1000);
    expect(jobsHere(mini)).toEqual([]);
    expect(read.task(again)?.state).toBe('ready');
    await lendWork(mini, mac);
    await isAtWork(mini, 'Once more');
    expect(read.task(again)?.machineId).toBe(miniId);
    expect(jobsHere(mini).map(({ machineId }) => machineId)).toEqual([macId]);
  });

  it('forgets it later when it was away meanwhile', async () => {
    const { pc, mac, mini, projectId, pcId, place, letGo } = await start(500);
    mini.scripts.push(workOn('Never ends', ...hang));
    const lost = await createTask(pc, projectId, 'Never ends');
    await isAtWork(mini, 'Never ends');
    await mini.stop();
    await letGo();
    await move(pc, mac, projectId);
    expect(mac.app.store.read.task(lost)).toMatchObject({ state: 'ready', fromHelper: false });
    expect(ownerHears(pc, projectId)).toContain('Mini');
    expect(existsSync(place.root)).toBe(true);
    await mini.restart();
    await connected(pc, mini);
    await eventually('the Mini to have nothing of it', async () => jobsHere(mini).length === 0 && !existsSync(place.root) && copyOf(mini, pcId, projectId) === null);
    expect(turnsOn(mini)).toEqual([]);
  });

  it('believes only a release that is signed, hears it from the new main as well, and works for no old main after that', async () => {
    const { pc, mac, mini, projectId, pcId, miniId, place, letGo } = await start(500);
    mini.scripts.push(workOn('Goes on', ...hang));
    await createTask(pc, projectId, 'Goes on');
    await isAtWork(mini, 'Goes on');
    const raw = await pairRaw(mini, 'Raw');
    const forged = { handoverId: randomUUID(), projectId, epoch: 7, digest: 'd'.repeat(64) };
    const pcPin = mini.app.store.read.machine(pcId)!.pin;
    const text = JSON.stringify(['minion-handover-1', forged.handoverId, projectId, pcPin, raw.key.pin, 7, forged.digest]);
    raw.say({ t: 'mains', mains: [{ projectId, epoch: 7, releases: [{ ...forged, signature: sign('sha256', Buffer.from(text), raw.key.key).toString('base64') }] }] });
    await eventually('the refusal', async () => mini.log.some(line => line.includes('claims a project without a proof')));
    expect(jobsHere(mini)).toHaveLength(1);
    expect(existsSync(place.repo)).toBe(true);
    await isAtWork(mini, 'Goes on');

    await pair(mac, mini);
    const before = photograph(pc);
    await mini.stop();
    await letGo();
    await eventually('the PC to have noticed', async () => (await pc.machine(mac)).state === 'connected' && pc.app.store.read.runningTurns({ projectId }).length === 0);
    await pc.stop();
    before.off();
    before.take('before');
    await pc.restart();
    await connected(pc, mac);
    await move(pc, mac, projectId);
    await confirm(mac, projectId);
    // The PC can't say it any more.
    await pc.stop();
    await share(mac, [{ id: miniId }], projectId);
    await mini.restart();
    await connected(mac, mini);
    await eventually('the Mini to have left the PC', async () => copyOf(mini, pcId, projectId) === null && !existsSync(place.root) && jobsHere(mini).length === 0);

    // An old backup of the PC, which only the Mini can reach. It thinks it is the main, and nobody helps it.
    await mac.stop();
    before.putBack('before');
    await pc.restart();
    await connected(pc, mini);
    await sleep(1500);
    expect(mini.app.store.read.projectCopies(pcId)).toEqual([]);
    expect(jobsHere(mini)).toEqual([]);
    expect(existsSync(place.root)).toBe(false);
    await mac.restart();
    await eventually('the PC to step down', async () => mainOn(pc, projectId) === 'elsewhere');
    expect(mainOn(mac, projectId)).toBe('here');
    before.remove();
  });
});
