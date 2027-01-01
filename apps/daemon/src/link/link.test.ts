import { existsSync } from 'node:fs';
import dgram from 'node:dgram';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LENDING, type Lending } from '@orc/contracts';
import { connected, dialRaw, eventually, helloOf, introduce, newKey, pair, startComputer, stepIs, stopComputers, type Computer } from './testing/link-bench.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
afterEach(stopComputers);

const CHECKS: Lending = { ...DEFAULT_LENDING, mode: 'checks', slots: 2 };
const two = () => Promise.all([startComputer('PC'), startComputer('Mac')]);
const lend = async (from: Computer, to: Computer, lending: Lending, more: { severalMains?: true } = {}) => from.browser.ask('setLending', { params: { id: await to.id() }, body: { lending, ...more } });
const unlink = async (here: Computer, other: Computer) => here.browser.call('unlinkMachine', { params: { id: await other.id() } });
const stateOf = async (here: Computer, other: Computer) => (await here.machine(other)).state;

describe('pairing', () => {
  it('links two computers once both owners have said yes, with nothing lent', async () => {
    const [pc, mac] = await two();
    const { number } = await introduce(pc, mac);
    expect(await mac.pairing()).toMatchObject({ side: 'types', step: { state: 'number', name: 'PC', version: expect.any(String) } });
    // The other screen has to be looked at, so this one doesn't show the number.
    expect(JSON.stringify(await mac.pairing())).not.toContain(number);
    expect((await pc.browser.ask('confirmLinkPairing', { body: {} })).json.error.code).toBe('conflict');
    expect((await pc.browser.ask('createLinkPairing')).json.error.code).toBe('busy');

    await mac.browser.call('confirmLinkPairing', { body: { number } });
    await stepIs(pc, 'confirm');
    expect([(await pc.state()).machines, (await mac.state()).machines]).toEqual([[], []]);
    await pc.browser.call('confirmLinkPairing', { body: {} });
    expect(await stepIs(pc, 'paired')).toEqual({ state: 'paired', machineId: await mac.id() });
    await connected(pc, mac);
    expect(await pc.machine(mac)).toMatchObject({ name: 'Mac', state: 'connected', lending: DEFAULT_LENDING, offer: { mode: 'off', free: 0, lendsToOthers: false }, accounts: [], running: { there: 0, here: 0 } });
    expect((await mac.machine(pc)).lastSeenAt).toBeGreaterThan(0);
  });

  it('refuses another version and names both', async () => {
    const [pc, old] = await Promise.all([startComputer('PC', { version: '0.4.0' }), startComputer('Mac', { version: '0.3.1' })]);
    const shown = await pc.browser.call('createLinkPairing');
    const code = 'code' in shown.step ? shown.step.code : '';
    await old.browser.call('joinLink', { body: { address: await pc.address(), code } });
    expect(await stepIs(old, 'failed')).toEqual({ state: 'failed', problem: 'version', versions: { here: '0.3.1', there: '0.4.0' } });
    expect(await stepIs(pc, 'failed')).toEqual({ state: 'failed', problem: 'version', versions: { here: '0.4.0', there: '0.3.1' } });
    expect((await pc.state()).machines).toEqual([]);
  });

  it('finds computers that show a code without an address, and connects to none of them by itself', async () => {
    const [pc, mac, mini] = await Promise.all([startComputer('PC'), startComputer('Mac'), startComputer('Mini')]);
    await mini.browser.call('findMachines');
    const shown = await pc.browser.call('createLinkPairing');
    await mac.browser.call('findMachines');
    const { machines, endsAt } = await eventually('the PC to be found', async () => {
      const found = await mac.browser.call('foundMachines');
      return found.machines.length > 0 && found;
    });
    expect(machines).toEqual([{ name: 'PC', address: await pc.address() }]);
    expect(endsAt).toBeGreaterThan(Date.now());
    expect(await pc.pairing()).toMatchObject({ step: { state: 'waiting' } });
    await mac.browser.call('joinLink', { body: { address: machines[0]!.address, code: 'code' in shown.step ? shown.step.code : '' } });
    await stepIs(mac, 'number');
  });

  it('pairs again when one side has forgotten the other, with nothing of the old link left', async () => {
    const [pc, mac] = await two();
    await pair(pc, mac);
    expect((await lend(mac, pc, CHECKS)).status).toBe(200);
    await mac.browser.call('turnOffLink');
    await unlink(pc, mac);
    // The Mac still believes that it is linked.
    expect(await stateOf(mac, pc)).toBe('offline');
    mac.options.timing!.retryMs = mac.options.timing!.maxRetryMs = 60_000;
    await mac.restart();
    await mac.browser.call('turnOnLink');
    await pair(pc, mac);
    expect((await mac.machine(pc)).lending).toEqual(DEFAULT_LENDING);
  });
});

describe('switched off', () => {
  it('does nothing by itself, in a new installation and after an update, until the owner turns it on', async () => {
    const listens = vi.spyOn(net.Server.prototype, 'listen');
    const sockets = vi.spyOn(dgram, 'createSocket');
    // Only the server of the page is no TLS one, because the doors for other devices are off too.
    const isListening = () => listens.mock.contexts.some(server => server instanceof tls.Server);
    const pc = await startComputer('PC', {}, { isOn: false });
    const expectNothing = async () => {
      expect((await pc.browser.call('getSettings')).machine.link).toBe(false);
      expect(await pc.state()).toMatchObject({ link: { state: 'off' }, machines: [], local: { fingerprint: '' } });
      expect(listens).toHaveBeenCalled();
      expect(isListening()).toBe(false);
      expect(sockets).not.toHaveBeenCalled();
      expect(existsSync(path.join(pc.dataDir, 'link-identity.json'))).toBe(false);
      expect(pc.log.join('\n')).not.toMatch(/linked computers/i);
    };
    await expectNothing();
    // As an older version leaves it: settings that the owner saved, without a word about linked computers.
    pc.app.store.tx(w => w.saveSettings({ general: { keepAwake: false }, machine: { allowedHosts: ['pc.example'] } }));
    await pc.restart();
    await expectNothing();

    // That the same look finds all of it once it is on.
    await pc.browser.call('turnOnLink');
    await pc.browser.call('createLinkPairing');
    expect(isListening()).toBe(true);
    expect(sockets).toHaveBeenCalled();
    expect(existsSync(path.join(pc.dataDir, 'link-identity.json'))).toBe(true);
    listens.mockRestore();
    sockets.mockRestore();
  });

  it('opens nothing until the owner turns it on, and closes all of it again', async () => {
    const pc = await startComputer('PC', {}, { isOn: false });
    expect((await pc.state()).link.state).toBe('off');
    expect(existsSync(path.join(pc.dataDir, 'link-identity.json'))).toBe(false);
    for (const name of ['createLinkPairing', 'findMachines'] as const) expect((await pc.browser.ask(name)).json.error.code, name).toBe('rule_broken');
    expect((await pc.browser.ask('joinLink', { body: { address: '127.0.0.1:5000', code: 'ABCD-EFGH-JKLM-NPQR' } })).json.error.code).toBe('rule_broken');
    expect((await pc.browser.ask('updateMachineSettings', { body: { link: true } })).json.error.code).toBe('invalid');
    expect((await pc.browser.call('turnOnLink')).link.state).toBe('on');
    const address = await pc.address();
    await pc.browser.call('createLinkPairing');
    const stranger = await dialRaw(address, newKey());
    await pc.browser.call('turnOffLink');
    await stranger.closed;
    await expect(dialRaw(address, newKey())).rejects.toThrow();
    expect(await pc.pairing()).toBeNull();
    stranger.say(helloOf('x'));
  });
});
