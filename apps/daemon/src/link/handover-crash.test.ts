/** What a crash of either computer leaves, in the moment after each step was stored, and what an old backup does. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  // All of it is there, and the PC has not heard that yet.
  const off = mac.app.store.subscribe(events => {
    for (const { type, payload } of events) if (type === 'handover.updated' && payload.handover.state === 'prepared') atPc.take('sent');
  });
  await move(pc, mac, projectId);
  off();
  atPc.off();
  atMac.off();
});
afterAll(async () => {
  await stopComputers();
  atPc?.remove();
  atMac?.remove();
});

type Step = HandoverState | 'before' | 'sent' | 'taken over';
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
  ['sent', 'prepared'],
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
  await mac.browser.call('unlinkMachine', { params: { id: pcId }, ...(onMac === 'prepared' && { body: { copyMayGo: true } }) });
  expect((await handoverOn(mac, projectId))?.state).toBe('cancelled');
  expect(stagingOn(mac)).toEqual([]);
  expect(existsSync(placeOn(mac))).toBe(false);
  expect(mac.app.store.read.project(projectId)).toBeNull();
});

describe('a new main that waits for the word of an old one that is gone', () => {
  const waiting = async (onPc: Step) => {
    await crashAt(onPc, 'prepared');
    await mac.restart();
    const { id, machineId: pcId } = (await mac.browser.call('listHandovers')).handovers[0]!;
    const unlink = async () => (await mac.browser.ask('unlinkMachine', { params: { id: pcId } })).json.error;
    const take = (name = 'repo') => mac.browser.ask('takeHandover', { params: { id }, body: { name } });
    /** All of it is still there, and nothing else has changed. */
    const isWaiting = async (): Promise<void> => {
      expect(await handoverOn(mac, projectId)).toMatchObject({ state: 'prepared', direction: 'in' });
      expect(mac.app.store.read.machine(pcId)?.revokedAt).toBeNull();
      expect(mac.app.store.read.project(projectId)).toBeNull();
      expect(mac.app.store.read.releases(projectId)).toEqual([]);
      expect(stagingOn(mac)).toHaveLength(1);
    };
    return { id, pcId, unlink, take, isWaiting };
  };

  it('keeps the copy when it is only unlinked, and takes the project over when the owner types its name', async () => {
    const { pcId, unlink, take, isWaiting } = await waiting('released');
    expect(await unlink()).toMatchObject({ code: 'conflict', details: { reason: 'copy' } });
    expect((await mac.browser.ask('renewLinkIdentity')).json.error.code).toBe('conflict');
    expect((await take('other')).json.error.code).toBe('invalid');
    await isWaiting();
    await mac.restart();
    await isWaiting();

    const off = mac.app.store.subscribe(events => {
      for (const { type, payload } of events) if (type === 'handover.updated' && payload.handover.state === 'done') atMac.take('taken over');
    });
    const taken = await take();
    off();
    expect(taken.json).toMatchObject({ id: projectId, main: { state: 'arrived', machineId: pcId, epoch: 3 } });
    expect(await handoverOn(mac, projectId)).toMatchObject({ state: 'done', needsConfirmation: true });
    expect(mac.app.store.read.machine(pcId)?.revokedAt).not.toBeNull();
    boardIsWhole(mac);
    expect((await take()).json.error.code).toBe('conflict');
    await eventually('nothing to be left of the move', async () => stagingOn(mac).length === 0);
    await confirm(mac, projectId);

    // The PC had given it up, so nobody has to choose when it comes back after all.
    await pc.restart();
    await eventually('the PC to hear that it was unlinked', async () => (await pc.machine(mac)).state === 'unlinked');
    await pair(pc, mac);
    await eventually('the PC to know who decides', async () => pc.app.store.read.project(projectId)?.mainEpoch === 3);
    expect([mainOn(pc, projectId), mainOn(mac, projectId)]).toEqual(['elsewhere', 'here']);
    await handoverIs(pc, projectId, 'done');
  });

  it('has either the copy or the project after a crash, and never neither', async () => {
    const { take, isWaiting, pcId } = await waiting('released');
    const rows = path.join(mac.dataDir, 'link', pcId, stagingOn(mac)[0]!, 'rows');
    const whole = readFileSync(rows);
    // It breaks in the middle: the link has ended and half of the rows are stored by then.
    writeFileSync(rows, whole.subarray(0, whole.length / 2));
    expect((await take()).status).toBeGreaterThanOrEqual(400);
    await isWaiting();
    writeFileSync(rows, whole);
    expect((await take()).status).toBe(200);

    // And it ends as soon as it is stored, before anything was cleaned up. Needs the test before this one.
    await crashAt('released', 'taken over');
    await mac.restart();
    expect(mainOn(mac, projectId)).toBe('arrived');
    expect(mac.app.store.read.machine(pcId)?.revokedAt).not.toBeNull();
    boardIsWhole(mac);
    await eventually('nothing to be left of the move', async () => stagingOn(mac).length === 0);
  });

  it.each<'here' | 'there'>(['here', 'there'])('rests together with an old one that had not given it up, until the owner chooses "%s"', async main => {
    const { take } = await waiting('sent');
    expect((await take()).status).toBe(200);
    await confirm(mac, projectId);
    await pc.restart();
    await eventually('the PC to hear that it was unlinked', async () => (await pc.machine(mac)).state === 'unlinked');
    // As long as they are not linked nobody can see that there are two.
    expect([mainOn(pc, projectId), mainOn(mac, projectId)]).toEqual(['here', 'here']);
    await pair(pc, mac);
    await eventually('both to rest', async () => mainOn(pc, projectId) === 'conflict' && mainOn(mac, projectId) === 'conflict');
    await pc.browser.call('chooseMain', { params: { id: projectId }, body: { main } });
    const [chosen, other] = main === 'here' ? [pc, mac] : [mac, pc];
    await eventually('one to go on', async () => mainOn(chosen, projectId) === 'here' && mainOn(other, projectId) === 'elsewhere');
    boardIsWhole(pc);
    boardIsWhole(mac);
  });
});
