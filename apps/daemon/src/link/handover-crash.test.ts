/** What a crash of either computer leaves, in the moment after each step was stored, and what an old backup does. */
import { existsSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { HandoverState, Id } from '@orc/contracts';
import { confirm, fill, handoverIs, handoverOn, isMain, mainOn, move, photograph, placeOn, stagingOn, startPair } from './testing/handover-bench.ts';
import { connected, eventually, pair, stopComputers } from './testing/link-bench.ts';
import type { Sharer } from './testing/share-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let pc: Sharer;
let mac: Sharer;
let projectId: Id;
let waits: Id;
let atPc: ReturnType<typeof photograph>;
let atMac: ReturnType<typeof photograph>;

beforeAll(async () => {
  ({ pc, mac } = await startPair());
  const filled = await fill(pc);
  ({ id: projectId } = filled.project);
  waits = filled.waits;
  atPc = photograph(pc);
  atMac = photograph(mac);
  atMac.take('before');
  await move(pc, mac, projectId);
  atPc.off();
  atMac.off();
});
afterAll(async () => {
  await stopComputers();
  atPc?.remove();
  atMac?.remove();
});

type Step = HandoverState | 'before';
const crashAt = async (onPc: Step, onMac: Step): Promise<void> => {
  // One that is stopped already can't say where it listens.
  await Promise.all([pc.stop().catch(() => {}), mac.stop().catch(() => {})]);
  atPc.putBack(onPc);
  atMac.putBack(onMac);
};
const boardIsWhole = (computer: Sharer): void => {
  expect(computer.app.store.read.tasks({ projectId }).map(({ state }) => state).toSorted()).toEqual(['merged', 'ready', 'review']);
  expect(computer.app.store.read.notes(projectId)).toHaveLength(1);
};

// The PC is ahead by a step where a message had not arrived yet.
it.each<[Step, Step]>([
  ['proposed', 'before'],
  ['proposed', 'proposed'],
  ['proposed', 'draining'],
  ['draining', 'draining'],
  ['copying', 'draining'],
  ['copying', 'copying'],
  ['copying', 'prepared'],
])('leaves the old main in place when both end while it is "%s" there and "%s" here', async (onPc, onMac) => {
  await crashAt(onPc, onMac);
  await pc.restart();
  // At once, and not only when the other one is back.
  expect(mainOn(pc, projectId)).toBe('here');
  await mac.restart();
  expect(isMain(mac, projectId)).toBe(false);
  await connected(pc, mac);
  await eventually('the Mac to have nothing of it', async () => (await handoverOn(mac, projectId))?.state !== 'prepared' && stagingOn(mac).length === 0 && !existsSync(placeOn(mac)));
  expect(mainOn(pc, projectId)).toBe('here');
  expect(mainOn(mac, projectId)).toBeNull();
  boardIsWhole(pc);
  // It goes on: a new try works.
  if (onPc === 'copying' && onMac === 'prepared') {
    await move(pc, mac, projectId);
    boardIsWhole(mac);
  }
});

it.each<[Step, Step]>([
  ['released', 'prepared'],
  ['released', 'done'],
  ['done', 'done'],
])('ends by itself when both end while it is "%s" there and "%s" here', async (onPc, onMac) => {
  await crashAt(onPc, onMac);
  await pc.restart();
  expect(mainOn(pc, projectId)).toBe('elsewhere');
  await mac.restart();
  await Promise.all([handoverIs(pc, projectId, 'done'), handoverIs(mac, projectId, 'done')]);
  expect(mainOn(pc, projectId)).toBe('elsewhere');
  expect(mainOn(mac, projectId)).toBe('arrived');
  boardIsWhole(mac);
  await eventually('the folders to be gone', async () => stagingOn(mac).length === 0);
});

it.each<Step>(['proposed', 'draining', 'copying'])('makes an old main step down that comes back from a backup of "%s"', async onPc => {
  await crashAt(onPc, 'done');
  await pc.restart();
  await mac.restart();
  await eventually('the PC to step down', async () => mainOn(pc, projectId) === 'elsewhere');
  expect(pc.app.store.read.project(projectId)).toMatchObject({ mainMachineId: await mac.id(), mainEpoch: 2 });
  expect(mainOn(mac, projectId)).toBe('arrived');
  expect((await pc.browser.ask('saveRules', { params: { id: projectId }, body: { rules: 'x' } })).json.error.code).toBe('rule_broken');
  expect((await pc.browser.ask('proposeHandover', { params: { id: projectId }, body: { machineId: await mac.id() } })).json.error.code).toBe('rule_broken');
});

it('takes the project once more when the new main comes back from a backup of "prepared"', async () => {
  await crashAt('done', 'prepared');
  await pc.restart();
  await mac.restart();
  await eventually('the Mac to have it', async () => mainOn(mac, projectId) === 'arrived');
  expect(mainOn(pc, projectId)).toBe('elsewhere');
  boardIsWhole(mac);
});

it('lets the owner take a project back that the other one never took', async () => {
  await crashAt('released', 'prepared');
  await pc.restart();
  const macId = (await pc.browser.call('listHandovers')).handovers[0]!.machineId;
  const params = { id: projectId };
  const seen = async () => {
    const handover = await handoverOn(pc, projectId);
    const project = await pc.browser.call('getProject', { params });
    return { state: handover?.state, direction: handover?.direction, main: project.main, machine: (await pc.state()).machines.find(({ id }) => id === macId)?.state };
  };
  const given = { state: 'released', direction: 'out', main: { state: 'elsewhere', machineId: macId, epoch: 2 } };
  expect(await seen()).toEqual({ ...given, machine: 'offline' });
  expect((await pc.browser.ask('recoverMain', { params, body: { name: 'repo' } })).json.error.code).toBe('conflict');
  expect((await pc.browser.ask('removeProject', { params })).json.error.code).toBe('conflict');
  await pc.browser.call('unlinkMachine', { params: { id: macId } });
  expect(await seen()).toEqual({ ...given, machine: 'unlinked' });
  await pc.restart();
  expect(await seen()).toEqual({ ...given, machine: 'unlinked' });

  expect((await pc.browser.ask('recoverMain', { params, body: { name: 'other' } })).status).toBe(400);
  await pc.browser.call('recoverMain', { params, body: { name: 'repo' } });
  expect(mainOn(pc, projectId)).toBe('here');
  expect(pc.app.store.read.project(projectId)).toMatchObject({ mainEpoch: 3, mainMachineId: null });
  expect((await handoverOn(pc, projectId))?.state).toBe('done');
  boardIsWhole(pc);
  await eventually('the request for the merge', async () => pc.app.store.read.pendingApprovals({ taskId: waits }).length === 1);
  expect(pc.app.store.read.releases(projectId).map(({ epoch }) => epoch)).toEqual([2, 3]);
});

it.each<'here' | 'there'>(['here', 'there'])('rests on both when the other one had taken it after all, until the owner chooses "%s"', async main => {
  await crashAt('released', 'done');
  await pc.restart();
  const macId = (await pc.browser.call('listHandovers')).handovers[0]!.machineId;
  await pc.browser.call('unlinkMachine', { params: { id: macId } });
  await pc.browser.call('recoverMain', { params: { id: projectId }, body: { name: 'repo' } });
  await mac.restart();
  await confirm(mac, projectId);
  await eventually('the Mac to hear that it was unlinked', async () => (await mac.machine(pc)).state === 'unlinked');
  // Two mains that don't talk. That can't be seen before they do.
  expect([mainOn(pc, projectId), mainOn(mac, projectId)]).toEqual(['here', 'here']);
  await pair(pc, mac);
  await eventually('both to rest', async () => mainOn(pc, projectId) === 'conflict' && mainOn(mac, projectId) === 'conflict');
  expect((await pc.browser.ask('saveRules', { params: { id: projectId }, body: { rules: 'x' } })).json.error.code).toBe('rule_broken');
  await pc.browser.call('chooseMain', { params: { id: projectId }, body: { main } });
  const [chosen, other] = main === 'here' ? [pc, mac] : [mac, pc];
  await eventually('one to go on', async () => mainOn(chosen, projectId) === 'here' && mainOn(other, projectId) === 'elsewhere');
  expect(chosen.app.store.read.project(projectId)!.mainEpoch).toBe(4);
  expect(other.app.store.read.project(projectId)!.mainEpoch).toBe(4);
});

it.each<Step>(['draining', 'copying', 'prepared'])('leaves nothing on the new main when it is unlinked at "%s"', async onMac => {
  await crashAt('copying', onMac);
  await mac.restart();
  const pcId = (await mac.browser.call('listHandovers')).handovers[0]!.machineId;
  await mac.browser.call('unlinkMachine', { params: { id: pcId } });
  expect((await handoverOn(mac, projectId))?.state).toBe('cancelled');
  expect(stagingOn(mac)).toEqual([]);
  expect(existsSync(placeOn(mac))).toBe(false);
  expect(mac.app.store.read.project(projectId)).toBeNull();
});
