import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LOCAL_HOST_NAME, MCP_PATH, routes, SOCKET_CLOSE_UNAUTHORIZED, terminalSocketPath, type RouteName } from '@orc/contracts';
import { browserOn, send } from '../testing/bench.ts';
import { HOST } from './testing/fake-tailscale.ts';
import { startPhoneBench, type PhoneBench } from './testing/phone-bench.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 90_000 });

let bench: PhoneBench;
let phone: string;
beforeAll(async () => {
  bench = await startPhoneBench();
  await bench.turnOn();
  phone = await bench.pair();
});
afterAll(() => bench?.dispose());

const me = '/api/auth/me';

describe('the remote port', () => {
  it('is open on this PC only', async () => {
    const addresses = Object.values(networkInterfaces()).flatMap(entries => (entries ?? []).filter(({ internal, family }) => !internal && family === 'IPv4'));
    for (const { address } of addresses) {
      const isOpen = new Promise(resolve => {
        const socket = net.connect({ host: address, port: bench.remotePort, timeout: 1000 }, () => (socket.destroy(), resolve(true)));
        socket.on('error', () => resolve(false));
        socket.on('timeout', () => (socket.destroy(), resolve(false)));
      });
      expect(await isOpen, address).toBe(false);
    }
  });

  it('never takes a request from this PC for a local one', async () => {
    const { remotePort: port } = bench;
    for (const host of [`${LOCAL_HOST_NAME}:${port}`, LOCAL_HOST_NAME, `127.0.0.1:${port}`, `localhost:${port}`, `${HOST}:${port}`, `evil.${HOST}`]) {
      for (const url of ['/healthz', '/', '/pair', me]) {
        expect((await send(port, { path: url, host, cookie: bench.pc.token })).status, `${host}${url}`).toBe(403);
      }
    }
    expect((await send(port, { path: '/healthz', host: HOST })).status).toBe(200);
    expect((await send(port, { path: me, host: HOST })).status).toBe(401);
  });

  it('refuses a wrong Host that comes through the public address', async () => {
    for (const host of [`${LOCAL_HOST_NAME}:${bench.remotePort}`, LOCAL_HOST_NAME, `127.0.0.1:${bench.remotePort}`, 'evil.example']) {
      const answer = await bench.fromOutside({ path: me, cookie: phone, headers: { host } });
      expect(answer.status, host).toBe(403);
    }
  });

  it('refuses a change without the right Origin', async () => {
    const change = { method: 'POST', path: '/api/auth/sign-out', cookie: phone };
    for (const origin of [null, 'null', `http://${HOST}`, 'https://evil.example', `http://${LOCAL_HOST_NAME}:${bench.mainPort}`]) {
      expect((await bench.fromOutside({ ...change, origin })).status, String(origin)).toBe(403);
    }
    const page = browserOn(bench.remotePort, phone, HOST, 'https');
    await expect(page.open(0, bench.store.epoch, { origin: null })).rejects.toThrow('403');
    await expect(page.open(0, bench.store.epoch, { origin: 'https://evil.example' })).rejects.toThrow('403');
    expect((await bench.fromOutside({ path: me, cookie: phone })).status).toBe(200);
  });

  it('refuses the cookie of the PC under the public name, for everything', async () => {
    for (const url of [me, '/api/settings', '/api/devices']) {
      expect((await bench.fromOutside({ path: url, cookie: bench.pc.token })).status, url).toBe(401);
    }
    const page = browserOn(bench.remotePort, bench.pc.token, HOST, 'https');
    await expect(page.open(0, bench.store.epoch)).rejects.toThrow('401');
  });

  it('lets a phone use no route that belongs to the PC', async () => {
    const names = (Object.keys(routes) as RouteName[]).filter(name => routes[name].access === 'local');
    expect(names).toEqual(expect.arrayContaining(['createPairing', 'turnOnPhoneAccess', 'turnOffPhoneAccess', 'updateMachineSettings', 'revokeDevice', 'getOpening', 'openProject', 'listTerminals', 'openTerminal', 'closeTerminal']));
    for (const name of names) {
      const { method, path } = routes[name];
      const answer = await bench.fromOutside({ method, path: path.replace(/:\w+/g, 'x'), cookie: phone, body: method === 'GET' ? undefined : {} });
      expect(answer.status, name).toBe(403);
    }
    const upgrade = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' };
    expect((await bench.fromOutside({ path: terminalSocketPath('x'), cookie: phone, origin: `https://${HOST}`, headers: upgrade })).status).toBe(403);
    expect((await bench.access()).state).toBe('on');
  });

  it('believes no forwarding header', async () => {
    const headers = {
      'x-forwarded-for': '127.0.0.1',
      'x-forwarded-host': `${LOCAL_HOST_NAME}:${bench.mainPort}`,
      'x-forwarded-proto': 'http',
      forwarded: `for=127.0.0.1;host=${LOCAL_HOST_NAME}`,
      'tailscale-user-login': 'owner@example.com',
    };
    const direct = { path: '/api/pairing', method: 'DELETE', cookie: phone, host: HOST, origin: `https://${HOST}`, headers };
    expect((await send(bench.remotePort, direct)).status).toBe(403);
    expect((await send(bench.remotePort, { path: me, host: HOST, headers })).status).toBe(401);
    expect((await send(bench.remotePort, { path: me, host: 'evil.example', cookie: phone, headers: { ...headers, 'x-forwarded-host': HOST } })).status).toBe(403);
  });

  it('refuses what comes in from the open internet', async () => {
    bench.tailscale.added['tailscale-funnel-request'] = '?1';
    try {
      for (const url of ['/', '/healthz', me]) expect((await bench.fromOutside({ path: url, cookie: phone })).status, url).toBe(403);
    } finally {
      delete bench.tailscale.added['tailscale-funnel-request'];
    }
  });

  it('has nothing for agents', async () => {
    const call = { method: 'POST', path: MCP_PATH, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } };
    for (const host of [HOST, `127.0.0.1:${bench.remotePort}`]) {
      expect([403, 404]).toContain((await send(bench.remotePort, { ...call, host })).status);
    }
  });
});

it('cuts off a phone with an open socket when it is removed', async () => {
  const token = await bench.pair();
  const page = await bench.socketFromOutside(token);
  const { device } = (await bench.fromOutside({ path: me, cookie: token })).json;
  await bench.pc.call('revokeDevice', { params: { id: device.id } });
  expect(await page.closed).toBe(SOCKET_CLOSE_UNAUTHORIZED);
  expect((await bench.fromOutside({ path: me, cookie: token })).status).toBe(401);
  await expect(bench.socketFromOutside(token)).rejects.toThrow('401');
  // The other phone is still there.
  expect((await bench.fromOutside({ path: me, cookie: phone })).status).toBe(200);
});

describe('one-time codes at the public address', () => {
  const redeem = (code: string) => bench.fromOutside({ method: 'POST', path: '/api/auth/exchange', body: { code, name: 'Phone' } });

  it('works once, and only under the name it was made for', async () => {
    const { code } = await bench.pc.call('createPairing', { body: { host: HOST } });
    const main = `${LOCAL_HOST_NAME}:${bench.mainPort}`;
    const onThePc = await send(bench.mainPort, { method: 'POST', path: '/api/auth/exchange', host: main, origin: `http://${main}`, body: { code, name: 'PC' } });
    expect(onThePc.json.error.code).toBe('expired');
    expect((await redeem(code)).status).toBe(200);
    expect((await redeem(code)).json.error.code).toBe('expired');
    expect((await redeem(bench.localCode())).json.error.code).toBe('expired');
  });

  // Last in this file: it leaves the public address locked for a minute.
  it('stops guessing without locking out the PC', async () => {
    let answer = await redeem('B'.repeat(43));
    for (let i = 0; i < 10 && answer.status !== 429; i++) answer = await redeem('B'.repeat(43));
    expect(answer.json.error.code).toBe('too_many_requests');
    const main = `${LOCAL_HOST_NAME}:${bench.mainPort}`;
    const onThePc = { method: 'POST', path: '/api/auth/exchange', host: main, origin: `http://${main}`, body: { code: bench.localCode(), name: 'PC' } };
    expect((await send(bench.mainPort, onThePc)).status).toBe(200);
  });
});
