import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhoneAccess } from '@orc/contracts';
import { waitFor } from '../testing/bench.ts';
import { remotePortFor } from './phone.ts';
import { HOST, proxied, type FakeState } from './testing/fake-tailscale.ts';
import { freePort, startPhoneBench, type PhoneBench } from './testing/phone-bench.ts';

// Each question to the stand-in starts a program, which takes long on a busy computer.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: PhoneBench;
const others: http.Server[] = [];
afterEach(async () => {
  await bench?.dispose();
  for (const server of others.splice(0)) server.close();
});

const ours = () => `http://127.0.0.1:${bench.remotePort}`;
const setCalls = () => bench.tailscale.calls().filter(call => call.includes('--bg'));
const answers = (port: number) =>
  new Promise<boolean>(resolve => {
    const socket = net.connect(port, '127.0.0.1', () => (socket.destroy(), resolve(true)));
    socket.on('error', () => resolve(false));
  });
const untilState = async (state: PhoneAccess['state']) => {
  for (const end = Date.now() + 10_000; ; await sleep(20)) {
    const access = await bench.access();
    if (access.state === state) return access;
    if (Date.now() > end) throw new Error(`Still ${access.state}: ${access.note}`);
  }
};
const otherProgram = async (answer: (request: http.IncomingMessage) => string): Promise<string> => {
  const server = http.createServer((request, response) => void response.end(answer(request)));
  others.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

it('has a port beside the main one', () => {
  expect(remotePortFor(4317)).toBe(4327);
  expect(remotePortFor(65530)).toBe(65520);
  expect(remotePortFor(0)).toBe(0);
});

describe('turning on and off', () => {
  it('lets a phone in through the public address, and shuts it out again', async () => {
    bench = await startPhoneBench();
    expect(await bench.access()).toEqual({ state: 'off', host: null, note: null, actionUrl: null, checkedAt: null });
    expect(await answers(bench.remotePort)).toBe(false);

    expect(await bench.turnOn()).toMatchObject({ state: 'on', host: HOST, note: null, checkedAt: expect.any(Number) });
    expect(bench.tailscale.state().config).toMatchObject(proxied(ours()));
    expect((await bench.pc.call('getSettings')).machine).toMatchObject({ phoneAccess: true, allowedHosts: [HOST] });
    expect(setCalls()).toEqual([`serve --bg --yes --https=443 --set-path=/ ${ours()}`]);

    const phone = await bench.pair();
    const socket = await bench.socketFromOutside(phone);
    await waitFor('the first event', () => socket.frames.some(frame => frame.includes('caught_up')));

    expect(await bench.turnOff()).toMatchObject({ state: 'off', host: null, note: null });
    await socket.closed;
    expect(await answers(bench.remotePort)).toBe(false);
    expect(bench.tailscale.state().config.Web).toEqual({});
    expect((await bench.pc.call('getSettings')).machine).toMatchObject({ phoneAccess: false, allowedHosts: [] });

    // The phone stays paired.
    await bench.turnOn();
    expect((await bench.fromOutside({ path: '/api/auth/me', cookie: phone })).json).toMatchObject({ local: false });
  });

  it('keeps the route when it is already right', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    expect((await bench.turnOn()).state).toBe('on');
    expect(setCalls()).toHaveLength(1);
  });

  it('can be turned off while it still waits for the certificate', async () => {
    bench = await startPhoneBench({ proofMs: 30_000, answerWithinMs: 100 });
    bench.tailscale.setCertificate('alert');
    expect(await bench.turnOn()).toMatchObject({ state: 'checking' });
    await waitFor('the route', () => bench.tailscale.state().config.Web);
    await bench.turnOff();
    await untilState('off');
    expect(bench.tailscale.state().config.Web).toEqual({});
  });

  it('gets there while the first certificate takes its time', async () => {
    bench = await startPhoneBench({ proofMs: 20_000 });
    bench.tailscale.setCertificate('alert');
    setTimeout(() => bench.tailscale.setCertificate('ready'), 1000);
    expect((await bench.turnOn()).state).toBe('on');
  });

  it('gives a pairing code only for an address that works', async () => {
    bench = await startPhoneBench();
    await bench.pc.call('updateMachineSettings', { body: { allowedHosts: [HOST] } });
    expect((await bench.pc.ask('createPairing', { body: { host: HOST } })).json.error.code).toBe('rule_broken');
    await bench.turnOn();
    expect((await bench.pc.ask('createPairing', { body: { host: 'other.example.ts.net' } })).json.error.code).toBe('rule_broken');
    expect((await bench.pc.call('createPairing', { body: { host: HOST } })).url).toMatch(`https://${HOST}/pair#code=`);
  });

  it('says so when the route cannot be removed yet, and does it later', async () => {
    bench = await startPhoneBench({ lookEveryMs: 300 });
    await bench.turnOn();
    bench.tailscale.set({ isRunning: false });
    expect(await bench.turnOff()).toMatchObject({ state: 'off', note: expect.stringContaining('could not be removed yet') });
    expect(await answers(bench.remotePort)).toBe(false);
    bench.tailscale.set({ isRunning: true });
    await waitFor('the route to go', () => !bench.tailscale.state().config.Web?.[`${HOST}:443`]);
    while ((await bench.access()).note !== null) await sleep(20);
  });
});

describe('what is missing', () => {
  const cases: [string, Partial<FakeState>, Partial<PhoneAccess>, string][] = [
    ['Tailscale is not running', { isRunning: false }, { state: 'signed_out', host: null }, 'Start Tailscale'],
    ['nobody is signed in', { backend: 'NeedsLogin' }, { state: 'signed_out' }, 'Sign in'],
    ['Tailscale is switched off', { backend: 'Stopped' }, { state: 'signed_out' }, 'switched off'],
    ['Tailscale is still connecting', { backend: 'Starting' }, { state: 'failed' }, 'still connecting'],
    ['the PC waits for approval', { backend: 'NeedsMachineAuth' }, { state: 'failed', actionUrl: 'https://console.tailscale.com/admin/machines' }, 'approved'],
    ['the network has no HTTPS', { hasHttps: false }, { state: 'needs_https', host: HOST, actionUrl: 'https://console.tailscale.com/admin/dns' }, 'HTTPS'],
    [
      'the network does not allow serve',
      { consentPage: 'https://login.tailscale.com/f/serve?node=n1CNTRL' },
      { state: 'needs_https', actionUrl: 'https://login.tailscale.com/f/serve?node=n1CNTRL' },
      'Open this page',
    ],
    ['serve is refused', { refusal: 'error: Access denied: serve config denied' }, { state: 'failed' }, 'Access denied'],
    ['the command hangs', { hangs: true }, { state: 'failed' }, 'did not answer in time'],
  ];
  it.each(cases)('says that %s', async (_, broken, expected, note) => {
    bench = await startPhoneBench({ commandMs: 3000 });
    bench.tailscale.set(broken);
    const access = await bench.turnOn();
    expect(access).toMatchObject({ actionUrl: null, ...expected, note: expect.stringContaining(note) });
    expect(bench.tailscale.state().config).toEqual({});
    expect((await bench.pc.call('getSettings')).machine.allowedHosts).toEqual([]);
    expect((await bench.pc.ask('createPairing', { body: { host: HOST } })).status).toBe(422);

    // After the page, the owner presses the button again.
    if (!access.actionUrl) return;
    bench.tailscale.set({ consentPage: undefined, backend: 'Running', hasHttps: true });
    expect((await bench.turnOn()).state).toBe('on');
  });

  it('says that Tailscale is not installed or too old', async () => {
    bench = await startPhoneBench();
    bench.tailscale.setVersion(null);
    expect(await bench.turnOn()).toMatchObject({ state: 'not_installed', host: null, note: expect.stringContaining('Install Tailscale') });
    bench.tailscale.setVersion('1.50.1');
    expect(await bench.turnOn()).toMatchObject({ state: 'failed', note: expect.stringContaining('too old') });
    expect(bench.tailscale.calls()).toEqual([]);
  });
});

describe('an address that belongs to somebody else', () => {
  const taken: [string, FakeState['config'], string][] = [
    ['a program', proxied('http://127.0.0.1:3000'), 'http://127.0.0.1:3000'],
    ['a folder', { TCP: { '443': { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/': { Path: 'C:\\Photos' } } } } }, 'C:\\Photos'],
    ['one path of it', { TCP: { '443': { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { '/api': { Proxy: 'http://127.0.0.1:3000' } } } } }, '/api'],
    ['the whole port', { TCP: { '443': { TCPForward: '127.0.0.1:5432' } } }, 'whole port'],
    ['a command in a terminal', { Foreground: { a: proxied('http://127.0.0.1:3000') } }, 'terminal'],
    ['the public', { ...proxied('http://127.0.0.1:3000'), AllowFunnel: { [`${HOST}:443`]: true } }, 'public on the internet'],
  ];
  it.each(taken)('is left alone when it leads to %s', async (_, config, text) => {
    bench = await startPhoneBench();
    bench.tailscale.set({ config });
    expect(await bench.turnOn()).toMatchObject({ state: 'route_taken', host: HOST, note: expect.stringContaining(text) });
    await bench.turnOff();
    await bench.quit();
    expect(bench.tailscale.state().config).toEqual(config);
    expect(bench.tailscale.calls().filter(call => /--bg|off$/.test(call))).toEqual([]);
    expect(await answers(bench.remotePort)).toBe(false);
  });

  it('is not touched when the stored routes cannot be understood', async () => {
    bench = await startPhoneBench();
    bench.tailscale.set({ config: { routes: 'in a new format' } as never });
    expect(await bench.turnOn()).toMatchObject({ state: 'failed', note: expect.stringContaining('Unknown fields') });
    expect(setCalls()).toEqual([]);
  });

  it('is given up when somebody takes it over later', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    const config = proxied('http://127.0.0.1:3000');
    bench.tailscale.set({ config });
    expect((await bench.turnOn()).state).toBe('route_taken');
    await bench.quit();
    expect(bench.tailscale.state().config).toEqual(config);
  });

  it('is shut when our own route was made public', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    bench.tailscale.set({ config: { ...bench.tailscale.state().config, AllowFunnel: { [`${HOST}:443`]: true } } });
    expect(await bench.turnOn()).toMatchObject({ state: 'route_taken', note: expect.stringContaining('Funnel') });
    expect(await answers(bench.remotePort)).toBe(false);
  });

  it('loses only our part when somebody adds a path to it', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    const { config } = bench.tailscale.state();
    config.Web![`${HOST}:443`]!.Handlers['/photos'] = { Proxy: 'http://127.0.0.1:3000' };
    bench.tailscale.set({ config });
    expect(await bench.turnOn()).toMatchObject({ state: 'route_taken', note: expect.not.stringContaining(ours()) });
    expect(bench.tailscale.state().config.Web![`${HOST}:443`]!.Handlers).toEqual({ '/photos': { Proxy: 'http://127.0.0.1:3000' } });
  });
});

describe('the proof', () => {
  it('fails when another program answers, even one that repeats the question', async () => {
    bench = await startPhoneBench();
    bench.tailscale.divertTo(await otherProgram(request => request.url?.split('/').at(-1) ?? ''));
    expect(await bench.turnOn()).toMatchObject({ state: 'failed', host: HOST, note: expect.stringContaining('not by this app') });
    bench.tailscale.divertTo(null);
    expect((await bench.turnOn()).state).toBe('on');
  });

  it('fails with a reason when there is no certificate, a wrong one, or no answer', async () => {
    bench = await startPhoneBench();
    bench.tailscale.setCertificate('alert');
    expect(await bench.turnOn()).toMatchObject({ state: 'failed', note: expect.stringContaining('is not ready') });
    await bench.quit();
    bench.tailscale.setCertificate('ready');
    await bench.start({ outside: { port: bench.tailscale.port } });
    expect(await untilState('failed')).toMatchObject({ note: expect.stringContaining('not valid for it') });
    await bench.quit();
    await bench.start({ outside: { port: await freePort() } });
    expect(await untilState('failed')).toMatchObject({ note: expect.stringContaining('does not answer') });
  });

  it('cannot be asked for by anybody outside the check', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    for (const token of ['', 'x', 'null', 'undefined']) {
      expect((await bench.fromOutside({ path: `/api/phone-access/proof/${token}` })).status).toBe(404);
    }
  });
});

describe('starting again', () => {
  it('comes back by itself after a proper end, which removed the route', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    await bench.quit();
    expect(bench.tailscale.state().config.Web).toEqual({});
    await bench.start();
    await untilState('on');
  });

  it('uses the route that a crash left, but checks everything again', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    await bench.crash();
    expect((await bench.access()).state).toBe('checking');
    await untilState('on');
    expect(setCalls()).toHaveLength(1);
    await bench.quit();
    expect(bench.tailscale.state().config.Web).toEqual({});
  });

  it('replaces its own old route when the port has changed', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    await bench.crash({ remotePort: await freePort() });
    await untilState('on');
    expect(bench.tailscale.state().config).toMatchObject(proxied(ours()));
  });

  it('leaves a route that somebody else made since the crash', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    const config = proxied('http://127.0.0.1:3000');
    await bench.crash({ networkId: () => (bench.tailscale.set({ config }), 'home') });
    await untilState('route_taken');
    await bench.quit();
    expect(bench.tailscale.state().config).toEqual(config);
  });

  it('removes a route that was left although phone access is off', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    bench.tailscale.set({ isRunning: false });
    await bench.turnOff();
    await bench.quit();
    bench.tailscale.set({ isRunning: true });
    await bench.start();
    await waitFor('the route to go', () => !bench.tailscale.state().config.Web?.[`${HOST}:443`]);
    expect((await bench.access()).state).not.toBe('on');
  });

  it('does not use a route it cannot prove to be its own as its own', async () => {
    bench = await startPhoneBench();
    bench.tailscale.set({ config: proxied(ours()) });
    expect((await bench.turnOn()).state).toBe('on');
    await bench.quit();
    // It works, but the owner made it, so it stays.
    expect(bench.tailscale.state().config).toEqual(proxied(ours()));
    expect(existsSync(path.join(bench.dir, 'data', 'phone-routes.json'))).toBe(false);
  });

  it('takes our route away from a port that another program got', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    const { port } = new URL(await otherProgram(() => 'not us'));
    // As if the other program had taken the old port.
    const routes = path.join(bench.dir, 'data', 'phone-routes.json');
    expect(JSON.parse(readFileSync(routes, 'utf8'))).toEqual({ [HOST]: ours() });
    await bench.crash({ remotePort: Number(port) });
    expect(await untilState('failed')).toMatchObject({ note: expect.stringContaining(`Port ${port}`) });
    expect(bench.tailscale.state().config.Web).toEqual({});
  });
});

describe('looking again', () => {
  const questions = () => bench.tailscale.calls().filter(call => call === 'status --json').length;

  it('notices by itself that the missing step was done', async () => {
    bench = await startPhoneBench({ lookEveryMs: 200 });
    bench.tailscale.set({ backend: 'NeedsLogin' });
    await bench.turnOn();
    bench.tailscale.set({ backend: 'Running' });
    await untilState('on');
  });

  it('asks Tailscale only when a phone is silent or the network has changed', async () => {
    let network = 'home';
    bench = await startPhoneBench({ lookEveryMs: 100, quietMs: 3_600_000, networkId: () => network });
    await bench.turnOn();
    const before = questions();
    await sleep(500);
    expect(questions()).toBe(before);
    network = 'train';
    await waitFor('another look', () => questions() > before);
    expect((await bench.access()).state).toBe('on');
  });

  it('checks when no phone was heard for a while, but not while one is there', async () => {
    bench = await startPhoneBench({ lookEveryMs: 100, quietMs: 300 });
    await bench.turnOn();
    const phone = await bench.pair();
    const socket = await bench.socketFromOutside(phone);
    // One look may have begun before the phone was there.
    await sleep(600);
    const before = questions();
    await sleep(800);
    expect(questions()).toBe(before);
    const { devices } = await bench.pc.call('listDevices');
    await bench.pc.call('revokeDevice', { params: { id: devices.find(({ kind }) => kind === 'remote')!.id } });
    await socket.closed;
    await waitFor('another look', () => questions() > before);
  });

  it('tells when the way in broke, and that it works again', async () => {
    bench = await startPhoneBench({ lookEveryMs: 100, quietMs: 0 });
    await bench.turnOn();
    bench.tailscale.divertTo('http://127.0.0.1:1');
    await untilState('failed');
    bench.tailscale.divertTo(null);
    await untilState('on');
  });

  it('follows the settings when they are changed elsewhere', async () => {
    bench = await startPhoneBench();
    await bench.turnOn();
    const before = questions();
    await bench.pc.call('updateMachineSettings', { body: { worktreesDir: null } });
    await bench.pc.call('updateMachineSettings', { body: { allowedHosts: [] } });
    expect(await untilState('failed')).toMatchObject({ note: expect.stringContaining('removed from the allowed addresses') });
    expect(questions()).toBe(before + 1);
    await bench.turnOn();
    await bench.pc.call('updateMachineSettings', { body: { phoneAccess: false } });
    await untilState('off');
    expect((await bench.pc.call('getSettings')).machine.allowedHosts).toEqual([]);
    expect(await answers(bench.remotePort)).toBe(false);
  });

  it('follows a new name of this PC', async () => {
    bench = await startPhoneBench({ lookEveryMs: 100, quietMs: 0 });
    await bench.turnOn();
    bench.tailscale.set({ host: 'laptop.example.ts.net' });
    await waitFor('the new name', () => bench.store.read.settings().machine.allowedHosts.includes('laptop.example.ts.net'));
    // Never "on" under the new name before it was checked, or under the old one that no longer works.
    expect(await untilState('on')).toMatchObject({ host: 'laptop.example.ts.net' });
    expect(bench.store.read.settings().machine.allowedHosts).toEqual(['laptop.example.ts.net']);
  });
});
