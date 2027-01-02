import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LENDING, type Lending } from '@orc/contracts';
import { VERSION } from '../version.ts';
import { connected, dialRaw, eventually, helloOf, isConnected, pair, pairRaw, startComputer, stopComputers, type Computer } from './testing/link-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const CHECKS: Lending = { ...DEFAULT_LENDING, mode: 'checks' };
const three = () => Promise.all([startComputer('PC'), startComputer('Mac'), startComputer('Mini')]);
const two = () => Promise.all([startComputer('PC'), startComputer('Mac')]);
const lend = async (from: Computer, to: Computer, lending: Lending, more: { severalMains?: true } = {}) => from.browser.ask('setLending', { params: { id: await to.id() }, body: { lending, ...more } });
const unlink = async (here: Computer, other: Computer) => here.browser.call('unlinkMachine', { params: { id: await other.id() } });
const stateOf = async (here: Computer, other: Computer) => (await here.machine(other)).state;

describe('a link', () => {
  it('says who is away, and since when', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    await mac.app.stop();
    const machine = await eventually('the Mac to be away', async () => (await pc.state()).machines.find(({ state }) => state === 'offline'));
    expect(machine.lastSeenAt).toBeGreaterThan(Date.now() - 10_000);
  });

  it('counts as lost when nothing more comes, as from a computer that sleeps', async () => {
    const pc = await startComputer('PC', { timing: { silenceMs: 800 } });
    const raw = await pairRaw(pc);
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect((await pc.state()).machines[0]?.state).toBe('connected');
    raw.answers = false;
    await raw.closed;
    expect((await pc.state()).machines[0]?.state).toBe('offline');
    // It wakes up in another network, and what was left of before doesn't stand in its way.
    const back = await dialRaw(await pc.address(), raw.key);
    back.say(helloOf('Raw'));
    await eventually('it to be back', async () => (await pc.state()).machines[0]?.state === 'connected');
  });

  it('is made again by itself, from either side', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    for (const computer of [mac, pc]) {
      await computer.restart();
      await connected(pc, mac);
    }
  });

  it('ends at once from each side, also with an open connection', async () => {
    const [pc, mac] = await two();
    for (const [here, there] of [[pc, mac], [mac, pc]] as const) {
      await pair(pc, mac);
      const folder = path.join(here.dataDir, 'link', await there.id());
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'x'), 'x');
      await unlink(here, there);
      expect(await stateOf(here, there)).toBe('unlinked');
      await eventually('the other side to know', async () => (await stateOf(there, here)) === 'unlinked');
      expect(existsSync(folder)).toBe(false);
      expect(here.app.store.read.events(0, 1000).map(({ type }) => type)).toContain('machine.unlinked');
    }
    // Not even by hand.
    expect((await lend(pc, mac, CHECKS)).json.error.code).toBe('rule_broken');
  });

  it('says so when a computer that was away comes back to a link that is over', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    await mac.browser.call('turnOffLink');
    await unlink(pc, mac);
    await mac.browser.call('turnOnLink');
    await eventually('the Mac to know', async () => (await stateOf(mac, pc)) === 'unlinked');
  });

  it('ends with a new key, and the old one no longer counts', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    const before = await pc.id();
    await pc.browser.call('renewLinkIdentity');
    expect(await pc.id()).not.toBe(before);
    expect((await pc.state()).machines).toMatchObject([{ state: 'unlinked' }]);
    await eventually('the Mac to know', async () => (await mac.state()).machines[0]?.state === 'unlinked');
    await pair(pc, mac);
    expect((await mac.state()).machines.map(({ state }) => state)).toEqual(['connected', 'unlinked']);
  });

  it('stays awake on mains power while it lends to a connected computer, and only then', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    expect(mac.isWaitingAwake()).toBe(false);
    const lendTo = async (mode: Lending['mode']) => mac.browser.call('setLending', { params: { id: await pc.id() }, body: { lending: { ...DEFAULT_LENDING, mode } } });
    const keepAwake = (on: boolean) => mac.browser.call('updateSettings', { body: { keepAwake: on } });
    const isSoon = (isAwake: boolean) => eventually(`the Mac ${isAwake ? 'to stay awake' : 'to sleep'}`, async () => mac.isWaitingAwake() === isAwake);

    await lendTo('checks');
    await isSoon(true);
    // Nothing runs, so it isn't kept awake on its battery.
    expect([mac.isAwake(), pc.isAwake(), pc.isWaitingAwake()]).toEqual([false, false, false]);
    await keepAwake(false);
    await isSoon(false);
    await keepAwake(true);
    await isSoon(true);
    await pc.stop();
    await isSoon(false);
    await pc.restart();
    await isSoon(true);
    await lendTo('off');
    await isSoon(false);
    await lendTo('checks');
    await isSoon(true);
    await mac.browser.call('turnOffLink');
    await isSoon(false);
  });

  it('only greets a computer with another version, and names both', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    mac.options.version = '0.3.1';
    await mac.restart();
    await eventually('the versions to differ', async () => (await stateOf(pc, mac)) === 'version_mismatch' && (await stateOf(mac, pc)) === 'version_mismatch');
    expect(await pc.machine(mac)).toMatchObject({ version: '0.3.1' });
    expect(pc.log.join('\n')).toContain(`same version of MINION: "Mac" has 0.3.1, this one has ${VERSION}`);
    expect(new Set(mac.newer)).toEqual(new Set([VERSION]));
    expect(pc.newer).toEqual([]);
    delete mac.options.version;
    await mac.restart();
    await connected(pc, mac);
  });
});

describe('any number of computers', () => {
  it('has one main with two helpers, that learn nothing of each other', async () => {
    const [pc, mac, mini] = await three();
    await pair(pc, mac);
    await pair(pc, mini);
    expect(await isConnected(pc, mac)).toBe(true);
    expect((await mac.state()).machines.map(({ name }) => name)).toEqual(['PC']);
    expect((await mini.state()).machines.map(({ name }) => name)).toEqual(['PC']);
    const events = JSON.stringify(mac.app.store.read.events(0, 1000)) + mac.log.join('\n') + JSON.stringify(await mac.state());
    expect(events).not.toContain('Mini');
    expect(events).not.toContain(await mini.id());

    await unlink(pc, mini);
    expect([await stateOf(pc, mini), await stateOf(pc, mac)]).toEqual(['unlinked', 'connected']);
    expect((await lend(mac, pc, CHECKS)).status).toBe(200);
    await eventually('the offer', async () => (await pc.machine(mac)).offer?.mode === 'checks');
    expect(await isConnected(pc, mac)).toBe(true);
  });

  it('has one helper for two mains, which both hear only that there are others', async () => {
    const [pc, mac, mini] = await three();
    await pair(pc, mac);
    await pair(mini, mac);
    expect((await lend(mac, pc, CHECKS)).status).toBe(200);
    expect((await lend(mac, mini, CHECKS)).json.error.code).toBe('rule_broken');
    expect((await lend(mac, mini, CHECKS, { severalMains: true })).status).toBe(200);
    await eventually('both offers', async () => (await pc.machine(mac)).offer?.lendsToOthers === true && (await mini.machine(mac)).offer?.mode === 'checks');
    expect(JSON.stringify(await pc.state())).not.toContain('Mini');

    await unlink(pc, mac);
    await eventually('the Mac to know', async () => (await stateOf(mac, pc)) === 'unlinked');
    expect(await isConnected(mini, mac)).toBe(true);
    await eventually('the offer to change', async () => (await mini.machine(mac)).offer?.lendsToOthers === false);
  });
});

describe('lending', () => {
  it('is for each direction alone, and tells no more than it has to', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    for (const [computer, accountId, alias] of [[pc, 'a-pc', 'Work'], [mac, 'a-mac', 'Mac account'], [mac, 'b-mac', 'Private']] as const) {
      computer.app.store.tx(w => {
        w.createAccount({ id: accountId, alias, provider: 'claude', auth: 'subscription', homeDir: path.join(computer.dataDir, accountId), sandbox: 'ready', createdAt: 1 });
        w.updateAccount(accountId, { status: 'ready', identity: alias === 'Private' ? 'private@example.com' : 'me@example.com' });
      });
    }
    expect((await lend(mac, pc, { ...CHECKS, accounts: ['nobody'] })).json.error.code).toBe('not_found');
    expect((await lend(mac, pc, { ...CHECKS, mode: 'custom', roles: ['developer'], accounts: ['a-mac'] })).status).toBe(200);
    const there = await eventually('the offer', async () => {
      const machine = await pc.machine(mac);
      return machine.offer?.mode === 'custom' && machine;
    });
    expect(there.offer).toMatchObject({ roles: ['developer'], slots: 1, free: 1 });
    expect(there.accounts).toMatchObject([{ accountId: 'a-pc', status: 'ready' }]);
    expect(pc.app.store.read.machineAccounts(await mac.id())).toHaveLength(1);
    // The other direction is still off.
    expect(there.lending.mode).toBe('off');
    expect((await mac.machine(pc)).offer?.mode).toBe('off');

    expect((await lend(mac, pc, { ...DEFAULT_LENDING, roles: ['developer'], accounts: ['a-mac'] })).status).toBe(200);
    await eventually('nothing to be lent', async () => (await pc.machine(mac)).offer?.mode === 'off');
    expect((await pc.machine(mac)).offer).toMatchObject({ roles: [], free: 0 });
    expect(pc.app.store.read.machineAccounts(await mac.id())).toEqual([]);
  });
});
